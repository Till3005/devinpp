import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { devinppDataDir } from './state-paths.ts';
import { readJsonForUpdate } from './json-store.ts';

export interface Bookmark {
  id: string;
  sessionId: string;
  note: string;
  messageId?: string;
  createdAt: string;
}

const defaultPath = join(devinppDataDir(), 'bookmarks.json');

export function readBookmarks(path = defaultPath): Bookmark[] {
  const raw = readJsonForUpdate(path, [] as unknown[], Array.isArray);
  return raw.filter((x) => x && typeof (x as Bookmark).id === 'string' && typeof (x as Bookmark).sessionId === 'string') as Bookmark[];
}

function writeBookmarks(items: Bookmark[], path = defaultPath) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(items, null, 2));
  renameSync(tmp, path);
}

export function addBookmark(sessionId: string, note: string, messageId?: string, path = defaultPath) {
  if (!sessionId) throw new Error('sessionId required');
  const clean = note.trim().slice(0, 500);
  if (!clean) throw new Error('note required');
  const items = readBookmarks(path);
  const bookmark = { id: `bm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, sessionId, note: clean, ...(messageId ? { messageId } : {}), createdAt: new Date().toISOString() };
  items.push(bookmark);
  writeBookmarks(items, path);
  return bookmark;
}

export function removeBookmark(id: string, path = defaultPath) {
  const items = readBookmarks(path);
  const next = items.filter((x) => x.id !== id);
  if (next.length === items.length) return false;
  writeBookmarks(next, path);
  return true;
}
