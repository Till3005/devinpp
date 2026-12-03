import { DatabaseSync } from 'node:sqlite';
import { statSync } from 'node:fs';

let cache: { key: string; rows: any[] } | null = null;

function fileStamp(path: string) {
  try { const st = statSync(path); return `${st.mtimeMs}:${st.size}`; } catch { return '0'; }
}

function copyRows(rows: any[]) {
  return rows.map((row) => ({ ...row }));
}

export function readLocalSessions(dbPath: string, limit = 20): any[] {
  const key = `${dbPath}:` + [dbPath, `${dbPath}-wal`, `${dbPath}-shm`].map(fileStamp).join('|') + `:${limit}`;
  if (cache?.key === key) return copyRows(cache.rows);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db.prepare(
      `WITH selected AS (
         SELECT id, title, model, created_at, last_activity_at, hidden
         FROM sessions
         WHERE hidden = 0
         ORDER BY last_activity_at DESC
         LIMIT ?
       ), agg AS (
         SELECT session_id,
                MAX(CAST(json_extract(metadata, '$.num_tokens_preceding') AS INTEGER)) AS tokens,
                COUNT(DISTINCT CASE WHEN json_extract(metadata, '$.is_system_prefix') IS NOT 1 THEN json_extract(chat_message, '$.message_id') END) AS turns,
                MIN(created_at) AS first_at,
                MAX(created_at) AS last_node_at
         FROM message_nodes
         WHERE session_id IN (SELECT id FROM selected)
         GROUP BY session_id
       ), last_roles AS (
         SELECT session_id, role FROM (
           SELECT session_id,
                  json_extract(chat_message, '$.role') AS role,
                  ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY created_at DESC, node_id DESC) AS rn
           FROM message_nodes
           WHERE session_id IN (SELECT id FROM selected)
             AND json_extract(chat_message, '$.role') IN ('user', 'assistant')
         ) WHERE rn = 1
       )
       SELECT s.id, s.title, s.model, s.created_at, s.last_activity_at, s.hidden,
              agg.tokens, agg.turns, agg.first_at, agg.last_node_at, last_roles.role AS last_role
       FROM selected s
       LEFT JOIN agg ON agg.session_id = s.id
       LEFT JOIN last_roles ON last_roles.session_id = s.id
       ORDER BY s.last_activity_at DESC`
    ).all(limit) as any[];
    const sessions = rows.map((r) => {
      const spanSec = Math.max(1, (r.last_node_at ?? r.created_at) - (r.first_at ?? r.created_at));
      const tokensPerMin = r.tokens && spanSec > 30 ? Math.round((r.tokens / spanSec) * 60) : null;
      return { ...r, kind: 'local', tokensPerMin, durationSec: spanSec, unfinished: r.last_role === 'user' };
    });
    cache = { key, rows: sessions };
    return copyRows(sessions);
  } finally {
    db.close();
  }
}
