import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const DEFAULT_COMPACT_THRESHOLD = 0.7;
export const COMPACT_RETRY_MS = 10 * 60 * 1000;
export const CONTEXT_PRESSURE_INSTRUCTION = 'Context-pressure invariant: remaining-context warnings are budgeting signals, never permission to abandon the task. If compaction occurs, reconstruct state and continue until the original acceptance criteria are fully met; do not rush, truncate, or skip verification merely because context is low.';

export interface CompactState {
  lastAttemptAt?: string;
  lastFingerprint?: string;
  lastResult?: 'attempting' | 'completed' | 'failed';
  lastError?: string;
}

export function compactionTerminal(params: any) {
  if (params?.success === true || params?.success === false) return true;
  const status = String(params?.status ?? '').toLowerCase();
  return ['completed', 'complete', 'succeeded', 'success', 'failed', 'cancelled', 'canceled', 'error'].includes(status);
}

export function compactionFailed(params: any) {
  return params?.success === false || ['failed', 'cancelled', 'canceled', 'error'].includes(String(params?.status ?? '').toLowerCase());
}

export function compactStatePath(outPath: string) {
  return outPath.replace(/\.jsonl$/, '') + '.compact.json';
}

export function readCompactState(path: string): CompactState {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return {}; }
}

export function writeCompactState(path: string, state: CompactState) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, path);
}

export function usageRatio(usage: { used?: number; size?: number } | null | undefined) {
  if (!usage?.used || !usage?.size || usage.size <= 0) return 0;
  return usage.used / usage.size;
}

export function usageFingerprint(usage: { used?: number; size?: number } | null | undefined) {
  return `${usage?.used ?? 0}/${usage?.size ?? 0}`;
}

export function shouldAutoCompact(usage: { used?: number; size?: number } | null | undefined, state: CompactState, nowMs = Date.now(), threshold = DEFAULT_COMPACT_THRESHOLD) {
  const ratio = usageRatio(usage);
  if (ratio < threshold) return { compact: false, ratio, reason: 'below-threshold' };
  const fingerprint = usageFingerprint(usage);
  const lastAttempt = Date.parse(state.lastAttemptAt ?? '');
  if (Number.isFinite(lastAttempt) && nowMs - lastAttempt < COMPACT_RETRY_MS) return { compact: false, ratio, reason: 'retry-backoff' };
  if (state.lastResult === 'completed' && state.lastFingerprint === fingerprint) return { compact: false, ratio, reason: 'already-compacted-at-usage' };
  return { compact: true, ratio, fingerprint };
}
