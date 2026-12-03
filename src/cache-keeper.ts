import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const CACHE_KEEPALIVE_PROMPT = '缓存保温：只回复 OK，不要执行任何其他操作。';
export const CACHE_KEEPALIVE_TTL_SEC = 300;
export const CACHE_KEEPALIVE_WARM_BEFORE_SEC = 30;
export const CACHE_KEEPALIVE_REPEAT_SEC = 120;
export const CACHE_KEEPALIVE_MIN_TOKENS = 8192;

export interface CacheKeepaliveState {
  sessions?: Record<string, { queuedAt?: string; auto?: boolean }>;
}

export function cacheKeepaliveStatePath(ledgerDir: string) {
  return join(ledgerDir, 'cache-keepalive.json');
}

export function readCacheKeepaliveState(ledgerDir: string): CacheKeepaliveState {
  try { return JSON.parse(readFileSync(cacheKeepaliveStatePath(ledgerDir), 'utf8')); } catch { return {}; }
}

export function writeCacheKeepaliveState(ledgerDir: string, state: CacheKeepaliveState) {
  const path = cacheKeepaliveStatePath(ledgerDir);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, path);
}

export function cacheKeepaliveDue(local: any, queueItems: any[], state: CacheKeepaliveState, nowSec: number) {
  if (!local?.watching || local.priority <= 0) return false;
  if (!/swe-2/i.test(local.model ?? '')) return false;
  if (!['idle', 'at_risk'].includes(local.assessment?.status)) return false;
  if (Number(local.tokens ?? 0) < CACHE_KEEPALIVE_MIN_TOKENS) return false;
  const lastAt = Number(local.last_node_at ?? local.last_activity_at ?? 0);
  if (!lastAt || nowSec - lastAt < CACHE_KEEPALIVE_TTL_SEC - CACHE_KEEPALIVE_WARM_BEFORE_SEC) return false;
  const existingItems = queueItems.filter((q) => q.sessionId === local.id && q.reason === 'cache-keepalive');
  if (existingItems.some((q) => q.state === 'pending')) return false;
  const recentQueueAt = Math.max(0, ...existingItems.map((q) => Date.parse(q.sentAt ?? q.createdAt ?? '') || 0));
  if (recentQueueAt && nowSec * 1000 - recentQueueAt < CACHE_KEEPALIVE_REPEAT_SEC * 1000) return false;
  const queuedAt = Date.parse(state.sessions?.[local.id]?.queuedAt ?? '') || 0;
  return !queuedAt || nowSec * 1000 - queuedAt >= CACHE_KEEPALIVE_REPEAT_SEC * 1000;
}
