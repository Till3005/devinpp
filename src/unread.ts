import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { devinppDataDir } from './state-paths.ts';
import { dirname, join } from 'node:path';

export interface UnreadSessionState {
  unread: boolean;
  updatedAt: string;
}

export interface UnreadState {
  updatedAt: string;
  sessions: Record<string, UnreadSessionState>;
}

const UNREAD_LIMIT = 500;
const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function unreadStatePath() {
  return process.env.DEVINPP_UNREAD_PATH ?? join(devinppDataDir(), 'unread.json');
}

function validSessionId(sessionId: string) {
  return SESSION_ID_PATTERN.test(String(sessionId ?? ''));
}

function normalize(raw: unknown): UnreadState {
  const source = raw && typeof raw === 'object' ? raw as any : {};
  const sessions: Record<string, UnreadSessionState> = {};
  for (const [sessionId, value] of Object.entries(source.sessions && typeof source.sessions === 'object' ? source.sessions : {})) {
    if (!validSessionId(sessionId)) continue;
    const entry = value as any;
    const updatedAt = typeof entry?.updatedAt === 'string' && !Number.isNaN(Date.parse(entry.updatedAt)) ? entry.updatedAt : new Date(0).toISOString();
    sessions[sessionId] = { unread: entry?.unread === true, updatedAt };
  }
  return {
    updatedAt: typeof source.updatedAt === 'string' && !Number.isNaN(Date.parse(source.updatedAt)) ? source.updatedAt : new Date(0).toISOString(),
    sessions: boundSessions(sessions),
  };
}

function boundSessions(sessions: Record<string, UnreadSessionState>) {
  return Object.fromEntries(
    Object.entries(sessions)
      .sort((a, b) => Date.parse(b[1].updatedAt) - Date.parse(a[1].updatedAt))
      .slice(0, UNREAD_LIMIT),
  );
}

let lastMutationMs = 0;

function mutationTimestamp() {
  lastMutationMs = Math.max(Date.now(), lastMutationMs + 1);
  return new Date(lastMutationMs).toISOString();
}

function writeState(path: string, state: UnreadState) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

export function readUnreadMap(path = unreadStatePath()): UnreadState {
  try {
    return normalize(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    return { updatedAt: new Date(0).toISOString(), sessions: {} };
  }
}

export function setSessionUnread(sessionId: string, unread: boolean, path = unreadStatePath()): UnreadState {
  if (!validSessionId(sessionId)) throw new Error('invalid sessionId');
  const state = readUnreadMap(path);
  const at = mutationTimestamp();
  state.sessions[sessionId] = { unread: unread === true, updatedAt: at };
  state.sessions = boundSessions(state.sessions);
  state.updatedAt = at;
  writeState(path, state);
  return state;
}

export function clearSessionUnread(sessionId: string, path = unreadStatePath()): UnreadState {
  if (!validSessionId(sessionId)) return readUnreadMap(path);
  const state = readUnreadMap(path);
  if (Object.hasOwn(state.sessions, sessionId)) {
    delete state.sessions[sessionId];
    state.updatedAt = mutationTimestamp();
    writeState(path, state);
  }
  return state;
}
