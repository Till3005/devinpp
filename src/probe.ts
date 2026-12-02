import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { connectAuthed } from './actions.ts';
import { applyPolicy, loadPolicy } from './policy.ts';
import { detectCooldown } from './detectors.ts';

export interface ProbeState {
  source?: string;
  sessionId?: string;
  at?: string;
  state?: 'available' | 'limited' | 'error';
  resetAt?: string;
  error?: string;
  nextProbeAt?: string;
  proof?: string;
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
  const minutes = Number(message.match(/reset in (\d+) minutes?/i)?.[1]);
  if (Number.isFinite(minutes) && minutes > 0) return new Date(Date.now() + minutes * 60_000).toISOString();
  const sec = Number(message.match(/(?:reset|retry)[^0-9]{0,20}(\d+)\s*s/i)?.[1]);
  if (!Number.isFinite(sec) || sec <= 0) return undefined;
  return new Date(Date.now() + sec * 1000).toISOString();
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
  try {
    client = await connectAuthed({
      bin: opts.bin,
      onEvent: (_method, params) => { if (prompting) observed.push(params); },
    });
    let loaded: any = null;
    if (sessionId) {
      try { loaded = await client.sessionLoad(sessionId, opts.cwd); } catch { loaded = null; }
    }
    if (!loaded) {
      loaded = await client.sessionNew(opts.cwd);
      sessionId = String((loaded as any).sessionId ?? (loaded as any).id);
    }
    if (!sessionId) throw new Error('probe session id missing');
    await applyPolicy(client, sessionId, loaded, loadPolicy(), () => {});
    try {
      prompting = true;
      await client.prompt(sessionId, 'Reply with exactly: OK');
      await new Promise((resolve) => setTimeout(resolve, 500));
      const cooldown = observed.map(cooldownEvidence).find(Boolean);
      const output = observed.map((params: any) => {
        const update = params?.update ?? {};
        return update.sessionUpdate === 'agent_message_chunk' ? String(update.content?.text ?? '') : '';
      }).join('').trim();
      const state: ProbeState = cooldown
        ? withNextProbeAt({ sessionId, at: new Date().toISOString(), state: 'limited', error: 'model cooldown or rate limit observed during probe', ...(cooldown.resetSeconds ? { resetAt: new Date(Date.now() + cooldown.resetSeconds * 1000).toISOString() } : {}) })
        : output === 'OK'
          ? { sessionId, at: new Date().toISOString(), state: 'available', proof: 'exact-output-ok' }
          : withNextProbeAt({ sessionId, at: new Date().toISOString(), state: 'error', error: `probe output mismatch: expected exact OK, got ${JSON.stringify(output || '(no output)')}` }, 5 * 60_000);
      writeProbeState(opts.ledgerDir, state);
      return state;
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      const limited = /cooldown|rate limit|429|model_cooldown/i.test(error);
      const state: ProbeState = withNextProbeAt({ sessionId, at: new Date().toISOString(), state: limited ? 'limited' : 'error', error, ...(limited ? { resetAt: cooldownResetAt(error) } : {}) }, limited ? 10 * 60_000 : 5 * 60_000);
      writeProbeState(opts.ledgerDir, state);
      return state;
    }
  } catch (e) {
    const state: ProbeState = withNextProbeAt({ sessionId, at: new Date().toISOString(), state: 'error', error: e instanceof Error ? e.message : String(e) }, 5 * 60_000);
    writeProbeState(opts.ledgerDir, state);
    return state;
  } finally {
    client?.dispose();
  }
}

let probeInFlight: Promise<ProbeState> | null = null;
export function runRateLimitProbeExclusive(opts: { ledgerDir: string; cwd: string; bin?: string }): Promise<ProbeState> {
  if (probeInFlight) return probeInFlight;
  probeInFlight = runRateLimitProbe(opts).finally(() => { probeInFlight = null; });
  return probeInFlight;
}
