import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export interface WorkspaceChoice {
  path: string;
  label: string;
  source: 'session_history' | 'trusted_workspaces';
  sessionCount: number;
  lastActivityAt: number | null;
  exists: boolean;
}

function canonicalPath(path: string) {
  try { return realpathSync(path); } catch { return resolve(path); }
}

function trustedPaths(path: string) {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (Array.isArray(parsed)) return parsed.filter((entry): entry is string => typeof entry === 'string');
    if (Array.isArray(parsed?.trusted_paths)) return parsed.trusted_paths.filter((entry: unknown): entry is string => typeof entry === 'string');
  } catch {
  }
  return [];
}

export function discoverWorkspaces(opts: { dbPath?: string; trustedPath?: string; max?: number } = {}): WorkspaceChoice[] {
  const dbPath = opts.dbPath ?? join(homedir(), '.local/share/devin/cli/sessions.db');
  const trustedPath = opts.trustedPath ?? join(homedir(), '.local/share/devin/cli/trusted_workspaces.json');
  const max = Math.max(1, Math.min(200, Math.floor(Number(opts.max ?? 40) || 40)));
  const byPath = new Map<string, WorkspaceChoice>();
  if (existsSync(dbPath)) {
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const columns = new Set((db.prepare('PRAGMA table_info(sessions)').all() as any[]).map((row) => String(row.name)));
      if (columns.has('working_directory')) {
        const lastExpr = columns.has('last_activity_at') ? 'MAX(last_activity_at)' : 'NULL';
        const hiddenWhere = columns.has('hidden') ? 'hidden = 0 AND ' : '';
        const rows = db.prepare(`SELECT working_directory, COUNT(*) AS cnt, ${lastExpr} AS last_at FROM sessions WHERE ${hiddenWhere}working_directory IS NOT NULL AND working_directory != '' GROUP BY working_directory ORDER BY last_at DESC`).all() as any[];
        for (const row of rows) {
          const raw = String(row.working_directory ?? '');
          if (!raw) continue;
          const path = canonicalPath(raw);
          const lastActivityAt = Number.isFinite(Number(row.last_at)) ? Number(row.last_at) : null;
          byPath.set(path, {
            path,
            label: basename(path) || path,
            source: 'session_history',
            sessionCount: Number(row.cnt ?? 0),
            lastActivityAt,
            exists: existsSync(path) && statSync(path).isDirectory(),
          });
        }
      }
    } catch {
    } finally {
      try { db?.close(); } catch {
      }
    }
  }
  for (const raw of trustedPaths(trustedPath)) {
    const path = canonicalPath(raw);
    if (byPath.has(path)) continue;
    let exists = false;
    try { exists = existsSync(path) && statSync(path).isDirectory(); } catch {
    }
    byPath.set(path, {
      path,
      label: basename(path) || path,
      source: 'trusted_workspaces',
      sessionCount: 0,
      lastActivityAt: null,
      exists,
    });
  }
  const choices = [...byPath.values()];
  const basenameCounts = new Map<string, number>();
  for (const choice of choices) {
    const key = (basename(choice.path) || choice.path).toLowerCase();
    basenameCounts.set(key, (basenameCounts.get(key) ?? 0) + 1);
  }
  for (const choice of choices) {
    const base = basename(choice.path) || choice.path;
    if ((basenameCounts.get(base.toLowerCase()) ?? 0) > 1) choice.label = `${basename(dirname(choice.path))}/${base}`;
  }
  return choices
    .sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0) || a.label.localeCompare(b.label) || a.path.localeCompare(b.path))
    .slice(0, max);
}

export function validateWorkspacePath(rawPath: string, approved: WorkspaceChoice[], allowCustomExistingDir = true): string {
  if (typeof rawPath !== 'string') throw new Error('workspace path must be a string');
  if (!rawPath.trim()) throw new Error('workspace path is empty');
  if (rawPath.includes('\0')) throw new Error('workspace path contains NUL');
  if (!rawPath.startsWith('/')) throw new Error('workspace path must be absolute');
  if (!existsSync(rawPath)) throw new Error(`workspace path does not exist: ${rawPath}`);
  if (!statSync(rawPath).isDirectory()) throw new Error(`workspace path is not a directory: ${rawPath}`);
  const canonical = canonicalPath(rawPath);
  if (allowCustomExistingDir) return canonical;
  const approvedPaths = new Set(approved.map((choice) => canonicalPath(choice.path)));
  if (!approvedPaths.has(canonical)) throw new Error(`workspace path is not an approved workspace: ${canonical}`);
  return canonical;
}
