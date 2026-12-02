import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { connectAuthed } from './actions.ts';
import { applyPolicy, loadPolicy } from './policy.ts';

export interface ProbeState {
  sessionId?: string;
  at?: string;
  state?: 'available' | 'limited' | 'error';
  resetAt?: string;
  error?: string;
}

export function probeStatePath(ledgerDir: string) { return join(ledgerDir, 'rate-limit-probe.json'); }
export function readProbeState(ledgerDir: string): ProbeState {
  try { return JSON.parse(readFileSync(probeStatePath(ledgerDir), 'utf8')); } catch { return {}; }
}
function writeProbeState(ledgerDir: string, state: ProbeState) {
  const path = probeStatePath(ledgerDir);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(state, null, 2));
}
function cooldownResetAt(message: string) {
  const sec = Number(message.match(/(?:reset|retry)[^0-9]{0,20}(\d+)\s*s/i)?.[1]);
  if (!Number.isFinite(sec) || sec <= 0) return undefined;
  return new Date(Date.now() + sec * 1000).toISOString();
}
export function probeBackoffAt(state: ProbeState, fallbackMs = 10 * 60_000) {
  return state.resetAt ?? new Date(Date.now() + fallbackMs).toISOString();
}

export async function runRateLimitProbe(opts: { ledgerDir: string; cwd: string; bin?: string }): Promise<ProbeState> {
  const prior = readProbeState(opts.ledgerDir);
  const client = await connectAuthed({ bin: opts.bin });
  let sessionId = prior.sessionId;
  try {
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
      await client.prompt(sessionId, 'OK');
      const state: ProbeState = { sessionId, at: new Date().toISOString(), state: 'available' };
      writeProbeState(opts.ledgerDir, state);
      return state;
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      const limited = /cooldown|rate limit|429|model_cooldown/i.test(error);
      const state: ProbeState = { sessionId, at: new Date().toISOString(), state: limited ? 'limited' : 'error', error, ...(limited ? { resetAt: cooldownResetAt(error) } : {}) };
      writeProbeState(opts.ledgerDir, state);
      return state;
    }
  } catch (e) {
    const state: ProbeState = { ...prior, at: new Date().toISOString(), state: 'error', error: e instanceof Error ? e.message : String(e) };
    writeProbeState(opts.ledgerDir, state);
    return state;
  } finally {
    client.dispose();
  }
}
