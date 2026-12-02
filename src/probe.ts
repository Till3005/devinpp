import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assertPromptCompleted, connectAuthed, withTimeout } from './actions.ts';
import { applyPolicy, loadPolicy } from './policy.ts';
import { detectCooldown } from './detectors.ts';
import { parseResetAtFromText } from './reset-time.ts';

export interface ProbeState {
  source?: string;
  sessionId?: string;
  at?: string;
  state?: 'available' | 'limited' | 'error';
  resetAt?: string;
  error?: string;
  nextProbeAt?: string;
  proof?: string;
  policy?: { model?: string; speed?: string };
  probesInSession?: number;
  retiredSessionIds?: string[];
}

export function probeAgeSeconds(state: ProbeState, nowMs = Date.now()) {
  const atMs = Date.parse(state.at ?? '');
  if (!Number.isFinite(atMs)) return null;
  return Math.max(0, Math.floor((nowMs - atMs) / 1000));
}

export function probeFreshness(state: ProbeState, nowMs = Date.now()): 'fresh' | 'stale' | 'unknown' {
  const atMs = Date.parse(state.at ?? '');
  if (!state.state || !Number.isFinite(atMs)) return 'unknown';
  if (state.state === 'available') return nowMs - atMs <= 60_000 ? 'fresh' : 'stale';
  const horizonMs = Date.parse(state.nextProbeAt ?? state.resetAt ?? '');
  if (Number.isFinite(horizonMs)) return nowMs <= horizonMs ? 'fresh' : 'stale';
  return nowMs - atMs <= 60_000 ? 'fresh' : 'stale';
}

export function decorateProbeState(state: ProbeState, nowMs = Date.now()): ProbeState & { freshness: ReturnType<typeof probeFreshness>; ageSeconds: number | null } {
  return { ...state, freshness: probeFreshness(state, nowMs), ageSeconds: probeAgeSeconds(state, nowMs) };
}


const PROBE_SESSION_MAX_TURNS = 20;
const PROBE_CONTROL_TIMEOUT_MS = 15_000;
function probePromptTimeoutMs() { return Number(process.env.DEVINPP_PROBE_PROMPT_TIMEOUT_MS ?? 60_000); }

export function probeSessionIds(state: ProbeState) {
  return new Set([state.sessionId, ...(Array.isArray(state.retiredSessionIds) ? state.retiredSessionIds : [])].filter(Boolean) as string[]);
}

export function probeStatePath(ledgerDir: string) { return join(ledgerDir, 'rate-limit-probe.json'); }
export function readProbeState(ledgerDir: string): ProbeState {
  try { return JSON.parse(readFileSync(probeStatePath(ledgerDir), 'utf8')); } catch { return {}; }
}
export function writeProbeState(ledgerDir: string, state: ProbeState) {
  const path = probeStatePath(ledgerDir);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, path);
}
function cooldownResetAt(message: string) {
  return parseResetAtFromText(message);
}
export function probeBackoffAt(state: ProbeState, fallbackMs = 10 * 60_000, nowMs = Date.now()) {
  const floor = nowMs + 30_000;
  const resetMs = Date.parse(state.resetAt ?? '');
  if (Number.isFinite(resetMs)) return new Date(Math.max(resetMs, floor)).toISOString();
  return new Date(nowMs + fallbackMs).toISOString();
}

function withNextProbeAt(state: ProbeState, fallbackMs = 10 * 60_000): ProbeState {
  return { ...state, nextProbeAt: probeBackoffAt(state, fallbackMs) };
}

function cooldownEvidence(payload: unknown) {
  const alerts = detectCooldown([{ type: 'notification', at: new Date().toISOString(), data: payload as Record<string, any> }]);
  if (!alerts.length) return null;
  return { resetSeconds: Number(alerts[0].evidence?.resetSeconds) || undefined };
}

export function recordDesktopRateLimit(ledgerDir: string, opts: { resetAt: string; evidence?: string }) {
  const prior = readProbeState(ledgerDir);
  const resetMs = Date.parse(opts.resetAt);
  if (!Number.isFinite(resetMs)) throw new Error('resetAt is invalid');
  const state: ProbeState = {
    ...prior,
    source: 'desktop-notification',
    at: new Date().toISOString(),
    state: 'limited',
    resetAt: new Date(resetMs).toISOString(),
    proof: undefined,
    error: opts.evidence?.slice(0, 500),
  };
  state.nextProbeAt = probeBackoffAt(state);
  writeProbeState(ledgerDir, state);
  return state;
}

export async function runRateLimitProbe(opts: { ledgerDir: string; cwd: string; bin?: string }): Promise<ProbeState> {
  const prior = readProbeState(opts.ledgerDir);
  const observed: unknown[] = [];
  let prompting = false;
  let client: Awaited<ReturnType<typeof connectAuthed>> | null = null;
  let sessionId = prior.sessionId;
  let probesBefore = Number(prior.probesInSession ?? 0);
  const retiredSessionIds = Array.isArray(prior.retiredSessionIds) ? [...prior.retiredSessionIds] : [];
  const persist = (state: ProbeState) => {
    const fullState = { ...state, ...(retiredSessionIds.length ? { retiredSessionIds } : {}) };
    writeProbeState(opts.ledgerDir, fullState);
    return fullState;
  };
  try {
    client = await connectAuthed({
      bin: opts.bin,
      onEvent: (_method, params) => { if (prompting) observed.push(params); },
    });
    if (sessionId && probesBefore >= PROBE_SESSION_MAX_TURNS) {
      retiredSessionIds.push(sessionId);
      try { await withTimeout(client.closeSession(sessionId), PROBE_CONTROL_TIMEOUT_MS, 'probe session close timed out'); } catch {
      }
      sessionId = undefined;
      probesBefore = 0;
    }
    let loaded: any = null;
    if (sessionId) {
      try { loaded = await withTimeout(client.sessionLoad(sessionId, opts.cwd), PROBE_CONTROL_TIMEOUT_MS, 'probe session load timed out'); } catch { loaded = null; }
    }
    if (!loaded) {
      loaded = await withTimeout(client.sessionNew(opts.cwd), PROBE_CONTROL_TIMEOUT_MS, 'probe session creation timed out');
      sessionId = String((loaded as any).sessionId ?? (loaded as any).id);
    }
    if (!sessionId) throw new Error('probe session id missing');
    const appliedPolicy = await withTimeout(applyPolicy(client, sessionId, loaded, loadPolicy(), () => {}), PROBE_CONTROL_TIMEOUT_MS, 'probe policy application timed out');
    const policyEvidence = { ...(appliedPolicy.model ? { model: appliedPolicy.model } : {}), ...(appliedPolicy.speed ? { speed: appliedPolicy.speed } : {}) };
    const probesInSession = probesBefore + 1;
    try {
      prompting = true;
      const res = await withTimeout(client.prompt(sessionId, 'Reply with exactly: OK'), probePromptTimeoutMs(), 'probe prompt timed out');
      assertPromptCompleted(res, 'rate-limit probe');
      await new Promise((resolve) => setTimeout(resolve, 500));
      const cooldown = observed.map(cooldownEvidence).find(Boolean);
      const output = observed.map((params: any) => {
        const update = params?.update ?? {};
        return update.sessionUpdate === 'agent_message_chunk' ? String(update.content?.text ?? '') : '';
      }).join('').trim();
      const state: ProbeState = cooldown
        ? withNextProbeAt({ sessionId, at: new Date().toISOString(), state: 'limited', error: 'model cooldown or rate limit observed during probe', policy: policyEvidence, probesInSession, ...(cooldown.resetSeconds ? { resetAt: new Date(Date.now() + cooldown.resetSeconds * 1000).toISOString() } : {}) })
        : output === 'OK'
          ? { sessionId, at: new Date().toISOString(), state: 'available', proof: 'exact-output-ok', policy: policyEvidence, probesInSession }
          : withNextProbeAt({ sessionId, at: new Date().toISOString(), state: 'error', error: `probe output mismatch: expected exact OK, got ${JSON.stringify(output || '(no output)')}`, policy: policyEvidence, probesInSession }, 5 * 60_000);
      return persist(state);
    } catch (e) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const error = e instanceof Error ? e.message : String(e);
      const cooldown = observed.map(cooldownEvidence).find(Boolean);
      const limited = Boolean(cooldown) || /cooldown|rate limit|429|model_cooldown/i.test(error);
      const resetAt = cooldown?.resetSeconds ? new Date(Date.now() + cooldown.resetSeconds * 1000).toISOString() : limited ? cooldownResetAt(error) : undefined;
      const state: ProbeState = withNextProbeAt({ sessionId, at: new Date().toISOString(), state: limited ? 'limited' : 'error', error, policy: policyEvidence, probesInSession, ...(resetAt ? { resetAt } : {}) }, limited ? 10 * 60_000 : 5 * 60_000);
      return persist(state);
    }
  } catch (e) {
    const state: ProbeState = withNextProbeAt({ sessionId, at: new Date().toISOString(), state: 'error', error: e instanceof Error ? e.message : String(e) }, 5 * 60_000);
    return persist(state);
  } finally {
    client?.dispose();
  }
}


function probeLockPath(ledgerDir: string) { return join(ledgerDir, 'rate-limit-probe.lock'); }


async function acquireProbeLock(ledgerDir: string) {
  mkdirSync(ledgerDir, { recursive: true });
  const path = probeLockPath(ledgerDir);
  const token = `${process.pid}:${Date.now()}:${Math.random()}`;
  for (let attempt = 0; attempt < 900; attempt += 1) {
    try {
      const fd = openSync(path, 'wx');
      writeSync(fd, token);
      closeSync(fd);
      const heartbeat = setInterval(() => {
        try {
          if (readFileSync(path, 'utf8') === token) utimesSync(path, new Date(), new Date());
        } catch {
        }
      }, 5_000);
      heartbeat.unref();
      return () => {
        clearInterval(heartbeat);
        try {
          if (readFileSync(path, 'utf8') === token) unlinkSync(path);
        } catch {
        }
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      try {
        if (Date.now() - statSync(path).mtimeMs > 30_000) unlinkSync(path);
      } catch {
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error('timed out waiting for rate-limit probe lock');
}

let probeInFlight: Promise<ProbeState> | null = null;
export function runRateLimitProbeExclusive(opts: { ledgerDir: string; cwd: string; bin?: string }): Promise<ProbeState> {
  if (probeInFlight) return probeInFlight;
  probeInFlight = (async () => {
    const waitStartedAt = Date.now();
    const release = await acquireProbeLock(opts.ledgerDir);
    try {
      const current = readProbeState(opts.ledgerDir);
      if (current.at && Date.parse(current.at) >= waitStartedAt) return current;
      return await runRateLimitProbe(opts);
    } finally {
      release();
    }
  })().finally(() => { probeInFlight = null; });
  return probeInFlight;
}
