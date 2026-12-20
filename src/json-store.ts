import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function isPlainJsonObject(value: unknown): value is Record<string, any> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

// codex++ load-for-update discipline (user_scripts.rs): a missing file means
// defaults; a read error (EPERM, EBUSY, EIO, ...) aborts the mutation so the
// file is never overwritten from an unreadable state; non-empty content that
// fails to parse — or parses to the wrong shape — is preserved next to the
// original at <file>.corrupt-<mtimeMs> before the caller proceeds from the
// fallback.
export function readJsonForUpdate<T>(path: string, fallback: T, isValid?: (value: unknown) => boolean): T {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw error;
  }
  if (!raw.trim()) return fallback;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    preserveCorruptState(path, raw);
    return fallback;
  }
  if (isValid && !isValid(parsed)) {
    preserveCorruptState(path, raw);
    return fallback;
  }
  return parsed as T;
}

function preserveCorruptState(path: string, raw: string) {
  try {
    const stamp = Math.floor(statSync(path).mtimeMs);
    const backupPath = `${path}.corrupt-${stamp}`;
    if (!existsSync(backupPath)) {
      writeFileSync(backupPath, raw);
      console.error(`devinpp: state file ${path} failed to parse; original preserved at ${backupPath}`);
    }
  } catch (error) {
    console.error(`devinpp: state file ${path} failed to parse and could not be preserved: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function writeJsonAtomic(path: string, value: unknown, mode?: number) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', mode != null ? { mode } : undefined);
  renameSync(tmp, path);
}
