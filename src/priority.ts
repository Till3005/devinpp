import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { devinppDataDir } from './state-paths.ts';
import { isPlainJsonObject, readJsonForUpdate } from './json-store.ts';

export const DEFAULT_SESSION_PRIORITY = 50;

export type SessionPriorities = Record<string, number>;

export function prioritiesPath() {
  return join(devinppDataDir(), 'session-priorities.json');
}

export function normalizePriority(value: unknown, fallback = DEFAULT_SESSION_PRIORITY) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

export function readSessionPriorities(path = prioritiesPath()): SessionPriorities {
  const raw = readJsonForUpdate(path, {} as Record<string, unknown>, isPlainJsonObject);
  const out: SessionPriorities = {};
  for (const [id, value] of Object.entries(raw ?? {})) out[id] = normalizePriority(value);
  return out;
}

export function writeSessionPriorities(priorities: SessionPriorities, path = prioritiesPath()) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(priorities, null, 2) + '\n');
  renameSync(tmp, path);
}

export function sessionPriority(id: string, priorities = readSessionPriorities()) {
  return normalizePriority(priorities[id], DEFAULT_SESSION_PRIORITY);
}

export function setSessionPriority(id: string, priority: unknown, path = prioritiesPath()) {
  const priorities = existsSync(path) ? readSessionPriorities(path) : {};
  priorities[id] = normalizePriority(priority);
  writeSessionPriorities(priorities, path);
  return priorities[id];
}

export function queuePriority(item: { priority?: unknown }, priorities = readSessionPriorities()) {
  return item.priority == null ? sessionPriority(String((item as any).sessionId ?? ''), priorities) : normalizePriority(item.priority);
}

export function compareRescueQueueItems(a: any, b: any, priorities = readSessionPriorities()) {
  const diff = queuePriority(b, priorities) - queuePriority(a, priorities);
  if (diff) return diff;
  const aDue = Date.parse(a.dueAt ?? '') || 0;
  const bDue = Date.parse(b.dueAt ?? '') || 0;
  if (aDue !== bDue) return aDue - bDue;
  return Date.parse(a.createdAt ?? '') - Date.parse(b.createdAt ?? '');
}

export function sortRescueQueue<T extends any>(items: T[], priorities = readSessionPriorities()) {
  return items.slice().sort((a, b) => compareRescueQueueItems(a, b, priorities));
}
