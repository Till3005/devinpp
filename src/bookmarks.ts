import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

export interface Bookmark {
  id: string;
  sessionId: string;
  note: string;
  messageId?: string;
  createdAt: string;
}

const defaultPath = join(homedir(), '.config', 'devinpp', 'bookmarks.json');

export function readBookmarks(path = defaultPath): Bookmark[] {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    return Array.isArray(raw) ? raw.filter((x) => x && typeof x.id === 'string' && typeof x.sessionId === 'string') : [];
  } catch {
    return [];
  }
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
