import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readLocalSessions } from '../src/local-sessions.ts';

const dir = mkdtempSync(join(tmpdir(), 'devinpp-index-bench-'));
const dbPath = join(dir, 'sessions.db');
const db = new DatabaseSync(dbPath);
db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, model TEXT, created_at INTEGER, last_activity_at INTEGER, hidden INTEGER);
CREATE TABLE message_nodes (node_id TEXT, session_id TEXT, created_at INTEGER, metadata TEXT, chat_message TEXT);
CREATE INDEX idx_message_nodes_session ON message_nodes(session_id);`);
const sessions = Number(process.argv[2] || 500);
const messagesPerSession = Number(process.argv[3] || 80);
const insertSession = db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, 0)');
const insertNode = db.prepare('INSERT INTO message_nodes VALUES (?, ?, ?, ?, ?)');
db.exec('BEGIN');
for (let s = 0; s < sessions; s += 1) {
  insertSession.run(`s-${s}`, `session ${s}`, 'swe-2-high', 1000 + s, 2000 + s);
  for (let m = 0; m < messagesPerSession; m += 1) {
    insertNode.run(`n-${s}-${m}`, `s-${s}`, 1000 + s * 100 + m, JSON.stringify({ num_tokens_preceding: m * 100, is_system_prefix: m === 0 ? 1 : 0 }), JSON.stringify({ message_id: `msg-${s}-${m}`, role: m === messagesPerSession - 1 ? 'assistant' : 'user' }));
  }
}
db.exec('COMMIT');
db.close();
const started = performance.now();
const rows = readLocalSessions(dbPath, 20);
const ms = performance.now() - started;
console.log(JSON.stringify({ sessions, messagesPerSession, rows: rows.length, ms: Math.round(ms * 10) / 10, first: rows[0]?.id, turns: rows[0]?.turns, unfinished: rows[0]?.unfinished }, null, 2));
rmSync(dir, { recursive: true, force: true });
