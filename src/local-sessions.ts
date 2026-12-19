import { DatabaseSync } from 'node:sqlite';
import { lstatSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

let cache: { key: string; rows: any[] } | null = null;
const sessionStatsCache = new Map<string, { sig: string; stats: any }>();

function fileStamp(path: string) {
  try { const st = statSync(path); return `${st.mtimeMs}:${st.size}`; } catch { return '0'; }
}


export interface RepoIdentity {
  repoName: string | null;
  gitBranch: string | null;
  repoRoot: string | null;
}

const REPO_IDENTITY_TTL_MS = 15_000;
const REPO_IDENTITY_CACHE_MAX = 256;
const repoIdentityCache = new Map<string, { atMs: number; identity: RepoIdentity }>();

function basenameOrNull(path: string | null | undefined) {
  const clean = String(path ?? '').replace(/[\/]+$/, '');
  if (!clean) return null;
  const name = basename(clean);
  return name && name !== '/' ? name : null;
}

function parseGitHead(headText: string | null, gitRoot: string | null, workingDirectory: string): RepoIdentity {
  const head = String(headText ?? '').trim();
  let gitBranch: string | null = null;
  const ref = head.match(/^ref:\s*refs\/heads\/(.+)$/);
  if (ref) gitBranch = ref[1].trim() || null;
  else if (/^[0-9a-f]{40}$/i.test(head)) gitBranch = head.slice(0, 7);
  return { repoName: basenameOrNull(gitRoot ?? workingDirectory), gitBranch, repoRoot: gitRoot };
}

function readGitIdentity(workingDirectory: string): RepoIdentity {
  let current = resolve(workingDirectory);
  for (let depth = 0; depth <= 6; depth += 1) {
    const gitPath = join(current, '.git');
    try {
      const stat = lstatSync(gitPath);
      if (stat.isDirectory()) {
        let head: string | null = null;
        try { head = readFileSync(join(gitPath, 'HEAD'), 'utf8'); } catch {}
        return parseGitHead(head, current, workingDirectory);
      }
      if (stat.isFile()) {
        const text = readFileSync(gitPath, 'utf8');
        const match = text.match(/^gitdir:\s*(.+)$/m);
        if (match) {
          const rawTarget = match[1].trim();
          const gitDir = rawTarget.startsWith('/') ? rawTarget : resolve(dirname(gitPath), rawTarget);
          let head: string | null = null;
          try { head = readFileSync(join(gitDir, 'HEAD'), 'utf8'); } catch {}
          return parseGitHead(head, current, workingDirectory);
        }
        return parseGitHead(null, current, workingDirectory);
      }
    } catch {
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return { repoName: basenameOrNull(workingDirectory), gitBranch: null, repoRoot: null };
}

export function resolveRepoIdentity(workingDirectory: string | null | undefined, opts: { nowMs?: number } = {}): RepoIdentity {
  const input = String(workingDirectory ?? '').trim();
  if (!input) return { repoName: null, gitBranch: null, repoRoot: null };
  const nowMs = opts.nowMs ?? Date.now();
  const cached = repoIdentityCache.get(input);
  const cacheAgeMs = cached ? nowMs - cached.atMs : null;
  if (cached && cacheAgeMs != null && cacheAgeMs >= 0 && cacheAgeMs < REPO_IDENTITY_TTL_MS) return { ...cached.identity };
  const identity = readGitIdentity(input);
  repoIdentityCache.set(input, { atMs: nowMs, identity });
  while (repoIdentityCache.size > REPO_IDENTITY_CACHE_MAX) {
    const oldest = repoIdentityCache.keys().next().value;
    if (oldest === undefined) break;
    repoIdentityCache.delete(oldest);
  }
  return { ...identity };
}

function copyRows(rows: any[]) {
  return rows.map((row) => ({ ...row }));
}

function tableColumns(db: DatabaseSync, table: string) {
  try {
    return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((row) => String(row.name)));
  } catch {
    return new Set<string>();
  }
}

function numberOrNull(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function legacySessionStats(db: DatabaseSync, sessionId: string) {
  const row = db.prepare(
    `WITH agg AS (
       SELECT session_id,
              MAX(CAST(json_extract(metadata, '$.num_tokens_preceding') AS INTEGER)) AS tokens,
              COUNT(DISTINCT CASE WHEN json_extract(metadata, '$.is_system_prefix') IS NOT 1 THEN json_extract(chat_message, '$.message_id') END) AS turns,
              MIN(created_at) AS first_at,
              MAX(created_at) AS last_node_at
       FROM message_nodes
       WHERE session_id = ?
       GROUP BY session_id
     ), last_roles AS (
       SELECT session_id, role FROM (
         SELECT session_id,
                json_extract(chat_message, '$.role') AS role,
                ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY created_at DESC, node_id DESC) AS rn
         FROM message_nodes
         WHERE session_id = ?
           AND json_extract(chat_message, '$.role') IN ('user', 'assistant')
       ) WHERE rn = 1
     )
     SELECT agg.tokens, agg.turns, agg.first_at, agg.last_node_at, last_roles.role AS last_role
     FROM agg
     LEFT JOIN last_roles ON last_roles.session_id = agg.session_id`
  ).get(sessionId, sessionId) as any;
  return {
    tokens: row?.tokens ?? null,
    turns: row?.turns ?? null,
    first_at: row?.first_at ?? null,
    last_node_at: row?.last_node_at ?? null,
    last_role: row?.last_role ?? null,
  };
}

function integerSessionStats(db: DatabaseSync, sessionId: string, cnt: number, fallbackAt: number | null) {
  if (cnt <= 0) {
    return { tokens: null, turns: null, first_at: null, last_node_at: null, last_role: null };
  }
  const first = db.prepare('SELECT created_at FROM message_nodes WHERE session_id = ? ORDER BY node_id ASC LIMIT 1').get(sessionId) as any;
  const tail = db.prepare(
    `SELECT node_id, created_at, json_extract(chat_message, '$.role') AS role,
            CAST(json_extract(metadata, '$.num_tokens_preceding') AS INTEGER) AS tok
     FROM message_nodes
     WHERE session_id = ?
     ORDER BY node_id DESC
     LIMIT 64`
  ).all(sessionId) as any[];
  const lastNodeAt = tail.reduce((max, row) => Math.max(max, numberOrNull(row.created_at) ?? 0), 0) || fallbackAt;
  let lastRole = tail.find((row) => row.role === 'user' || row.role === 'assistant')?.role ?? null;
  if (!lastRole) {
    lastRole = (db.prepare(
      `SELECT json_extract(chat_message, '$.role') AS role
       FROM message_nodes
       WHERE session_id = ?
         AND json_extract(chat_message, '$.role') IN ('user', 'assistant')
       ORDER BY node_id DESC
       LIMIT 1`
    ).get(sessionId) as any)?.role ?? null;
  }
  const tailTokens = tail.map((row) => numberOrNull(row.tok)).filter((n): n is number => n != null && n > 0);
  const tokens = cnt <= 2000
    ? (db.prepare(`SELECT MAX(CAST(json_extract(metadata, '$.num_tokens_preceding') AS INTEGER)) AS tokens FROM message_nodes WHERE session_id = ?`).get(sessionId) as any)?.tokens ?? null
    : tailTokens.length ? Math.max(...tailTokens) : null;
  const turns = cnt <= 2000
    ? (db.prepare(`SELECT COUNT(DISTINCT CASE WHEN json_extract(metadata, '$.is_system_prefix') IS NOT 1 THEN json_extract(chat_message, '$.message_id') END) AS turns FROM message_nodes WHERE session_id = ?`).get(sessionId) as any)?.turns ?? null
    : cnt;
  return {
    tokens,
    turns,
    first_at: first?.created_at ?? null,
    last_node_at: lastNodeAt ?? null,
    last_role: lastRole,
  };
}

export function readLocalSessionModelMap(dbPath: string): Map<string, string> {
  const models = new Map<string, string>();
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    for (const row of db.prepare('SELECT id, model FROM sessions').all() as Array<{ id?: string; model?: string }>) {
      if (row.id && row.model) models.set(row.id, row.model);
    }
  } catch {
  } finally {
    try { db?.close(); } catch {
    }
  }
  return models;
}

export function readLocalSessions(dbPath: string, limit = 20): any[] {
  const key = `${dbPath}:` + [dbPath, `${dbPath}-wal`].map(fileStamp).join('|') + `:${limit}`;
  if (cache?.key === key) return copyRows(cache.rows);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const sessionColumns = tableColumns(db, 'sessions');
    const nodeColumns = tableColumns(db, 'message_nodes');
    const workingDirectoryExpr = sessionColumns.has('working_directory') ? 'working_directory' : 'NULL AS working_directory';
    const agentModeExpr = sessionColumns.has('agent_mode') ? 'agent_mode' : 'NULL AS agent_mode';
    const integerNodeId = [...nodeColumns].length > 0 && /INT/i.test(String((db.prepare('PRAGMA table_info(message_nodes)').all() as any[]).find((row) => row.name === 'node_id')?.type ?? ''));
    const sessions = db.prepare(
      `SELECT id, title, model, created_at, last_activity_at, hidden, ${workingDirectoryExpr}, ${agentModeExpr}
       FROM sessions
       WHERE hidden = 0
       ORDER BY last_activity_at DESC
       LIMIT ?`
    ).all(limit) as any[];
    const nowSec = Math.floor(Date.now() / 1000);
    const rows = sessions.map((s) => {
      const countRow = db.prepare('SELECT COUNT(*) AS cnt, MAX(node_id) AS max_node_id FROM message_nodes WHERE session_id = ?').get(s.id) as any;
      const cnt = Number(countRow?.cnt ?? 0);
      const sig = `${s.last_activity_at}:${cnt}:${countRow?.max_node_id ?? ''}`;
      const cacheKey = `${dbPath}::${s.id}`;
      const cached = sessionStatsCache.get(cacheKey);
      let stats: any;
      if (cached?.sig === sig && nowSec - Number(s.last_activity_at ?? 0) > 120) {
        stats = cached.stats;
      } else {
        stats = integerNodeId
          ? integerSessionStats(db, String(s.id), cnt, numberOrNull(s.last_activity_at ?? s.created_at))
          : legacySessionStats(db, String(s.id));
        sessionStatsCache.set(cacheKey, { sig, stats });
        while (sessionStatsCache.size > 500) {
          const oldest = sessionStatsCache.keys().next().value;
          if (oldest === undefined) break;
          sessionStatsCache.delete(oldest);
        }
      }
      const firstAt = stats.first_at ?? s.created_at;
      const lastNodeAt = stats.last_node_at ?? s.created_at;
      const spanSec = Math.max(1, lastNodeAt - firstAt);
      const tokensPerMin = stats.tokens && spanSec > 30 ? Math.round((stats.tokens / spanSec) * 60) : null;
      return {
        ...s,
        working_directory: s.working_directory ?? null,
        agent_mode: s.agent_mode ?? null,
        tokens: stats.tokens,
        turns: stats.turns,
        first_at: stats.first_at,
        last_node_at: stats.last_node_at,
        last_role: stats.last_role,
        kind: 'local',
        tokensPerMin,
        durationSec: spanSec,
        unfinished: stats.last_role === 'user',
      };
    });
    cache = { key, rows };
    return copyRows(rows);
  } finally {
    db.close();
  }
}
