import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

function quoted(value: string) {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').slice(0, 220);
}

export function notifyUser(title: string, body: string, subtitle = '') {
  if (process.platform !== 'darwin' || process.env.DEVINPP_NOTIFY === '0') return false;
  try {
    execFileSync('osascript', ['-e', `display notification "${quoted(body)}" with title "${quoted(title)}" subtitle "${quoted(subtitle)}"`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export function notificationStatePath() {
  return join(homedir(), '.config', 'devinpp', 'notifications.json');
}

function readNotificationState(path = notificationStatePath()): Record<string, string> {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return {}; }
}

function writeNotificationState(state: Record<string, string>, path = notificationStatePath()) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, path);
}

export function notifyOnce(key: string, title: string, body: string, repeatMs: number, path = notificationStatePath()) {
  const state = readNotificationState(path);
  const last = Date.parse(state[key] ?? '');
  const now = Date.now();
  if (Number.isFinite(last) && now - last < repeatMs) return false;
  if (!notifyUser(title, body)) return false;
  state[key] = new Date(now).toISOString();
  writeNotificationState(state, path);
  return true;
}
