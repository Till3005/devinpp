import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { basename, normalize } from 'node:path';

export interface SearchHit {
  sessionId: string;
  title: string | null;
  model: string | null;
  workingDirectory: string | null;
  nodeId: number;
  createdAt: number;
  role: string;
  snippet: string;
}

export interface TranscriptToolItem {
  toolCallId: string;
  title: string;
  kind: string;
  status: 'running' | 'completed' | 'failed' | 'interrupted' | 'unknown';
  inferenceToolName: string | null;
  paths: string[];
  commandPreview: string | null;
  outputPreview: string | null;
  truncated: boolean;
}

export interface TranscriptMessage {
  nodeId: number;
  messageId: string;
  role: 'user' | 'assistant';
  createdAt: number;
  text: string;
  thinking: string | null;
  model: string | null;
  finishReason: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  tps: number | null;
  ttftMs: number | null;
  tools: TranscriptToolItem[];
  truncated: boolean;
}

export interface SubagentSummary {
  agentId: string;
  chainNodeId: number;
  updatedAt: number;
  active: boolean;
}

export interface SessionTranscript {
  sessionId: string;
  title: string | null;
  model: string | null;
  agentMode: string | null;
  workingDirectory: string | null;
  createdAt: number | null;
  lastActivityAt: number | null;
  totalMessages: number;
  messages: TranscriptMessage[];
  subagents: SubagentSummary[];
  truncated: boolean;
}

function parseJson(text: unknown) {
  if (typeof text !== 'string' || !text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

function finiteNumber(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function positiveNumber(value: unknown) {
  const n = finiteNumber(value);
  return n != null && n > 0 ? n : null;
}

function collapse(text: string) {
  return text.replace(/\s+/g, ' ').trim();
}

function bounded(text: unknown, max: number): { text: string | null; truncated: boolean } {
  if (typeof text !== 'string' || !text) return { text: null, truncated: false };
  return text.length > max ? { text: text.slice(0, max), truncated: true } : { text, truncated: false };
}

export function sanitizeFtsQuery(raw: string): string {
  return String(raw ?? '')
    .split(/\s+/)
    .map((term) => term.replace(/["\0-\u001f]+/g, '').trim())
    .filter(Boolean)
    .slice(0, 12)
    .map((term) => `"${term}"`)
    .join(' ');
}

function queryTerms(raw: string) {
  return String(raw ?? '')
    .split(/\s+/)
    .map((term) => term.replace(/["\0-\u001f]+/g, '').trim())
    .filter(Boolean)
    .slice(0, 12);
}

function tableExists(db: DatabaseSync, table: string) {
  try {
    return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) != null;
  } catch {
    return false;
  }
}

function tableColumns(db: DatabaseSync, table: string) {
  try {
    return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((row) => String(row.name)));
  } catch {
    return new Set<string>();
  }
}

function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === 'string') parts.push(block);
    else if (block && typeof block === 'object') {
      const item = block as any;
      if (typeof item.text === 'string') parts.push(item.text);
      else if (typeof item.content === 'string') parts.push(item.content);
      else if (item.content && typeof item.content === 'object' && typeof item.content.text === 'string') parts.push(item.content.text);
    }
  }
  return parts.join('\n');
}

function escapeLike(term: string) {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function snippetFor(text: string, terms: string[], size = 220) {
  const clean = collapse(text);
  if (!clean) return '';
  const lower = clean.toLowerCase();
  let index = -1;
  for (const term of terms) {
    const found = lower.indexOf(term.toLowerCase());
    if (found >= 0 && (index < 0 || found < index)) index = found;
  }
  if (index < 0) return clean.slice(0, size);
  const start = Math.max(0, index - Math.floor(size / 2));
  const end = Math.min(clean.length, start + size);
  const adjustedStart = Math.max(0, end - size);
  return `${adjustedStart > 0 ? '…' : ''}${clean.slice(adjustedStart, end)}${end < clean.length ? '…' : ''}`;
}

export function searchSessions(dbPath: string, query: string, opts: { limit?: number; sessionId?: string; role?: 'user' | 'assistant'; project?: string } = {}): { query: string; sanitizedQuery: string; hits: SearchHit[]; mode: 'fts5' | 'like' } {
  const sanitizedQuery = sanitizeFtsQuery(query);
  const empty = { query, sanitizedQuery, hits: [], mode: 'like' as const };
  if (!existsSync(dbPath) || !sanitizedQuery) return empty;
  const limit = Math.max(1, Math.min(100, Math.floor(Number(opts.limit ?? 30) || 30)));
  const terms = queryTerms(query);
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const hasFts = tableExists(db, 'message_search');
    const params: any[] = [];
    const where: string[] = [];
    let sql: string;
    let mode: 'fts5' | 'like';
    if (hasFts) {
      mode = 'fts5';
      sql = `SELECT m.session_id, m.node_id, m.created_at, m.chat_message,
        json_extract(m.chat_message, '$.role') AS role,
        s.title, s.model, s.working_directory
        FROM message_search ms
        CROSS JOIN message_nodes m ON m.row_id = ms.rowid
        CROSS JOIN sessions s ON s.id = m.session_id
        WHERE message_search MATCH ? AND s.hidden = 0`;
      params.push(sanitizedQuery);
    } else {
      mode = 'like';
      sql = `SELECT m.session_id, m.node_id, m.created_at, m.chat_message,
        json_extract(m.chat_message, '$.role') AS role,
        s.title, s.model, s.working_directory
        FROM message_nodes m
        JOIN sessions s ON s.id = m.session_id
        WHERE s.hidden = 0`;
      for (const term of terms) {
        where.push(`m.chat_message LIKE ? ESCAPE '\\'`);
        params.push(`%${escapeLike(term)}%`);
      }
    }
    if (where.length) sql += ` AND (${where.join(' AND ')})`;
    if (opts.sessionId) {
      sql += ' AND m.session_id = ?';
      params.push(opts.sessionId);
    }
    if (opts.role) {
      sql += ` AND json_extract(m.chat_message, '$.role') = ?`;
      params.push(opts.role);
    }
    if (opts.project) {
      sql += ` AND lower(COALESCE(s.working_directory, '') || ' ' || COALESCE(s.title, '')) LIKE ? ESCAPE '\\'`;
      params.push(`%${escapeLike(String(opts.project).toLowerCase())}%`);
    }
    sql += ' ORDER BY m.created_at DESC, m.node_id DESC LIMIT ?';
    params.push(limit);
    const rows = db.prepare(sql).all(...params) as any[];
    const hits = rows.map((row) => {
      const message = parseJson(row.chat_message) ?? {};
      const text = textFromContent(message.content) || String(row.chat_message ?? '');
      return {
        sessionId: String(row.session_id),
        title: row.title ?? null,
        model: row.model ?? null,
        workingDirectory: row.working_directory ?? null,
        nodeId: Number(row.node_id),
        createdAt: Number(row.created_at),
        role: String(row.role ?? ''),
        snippet: snippetFor(text, terms),
      };
    });
    return { query, sanitizedQuery, hits, mode };
  } catch {
    return { query, sanitizedQuery, hits: [], mode: tableExists(db as DatabaseSync, 'message_search') ? 'fts5' : 'like' };
  } finally {
    try { db?.close(); } catch {
    }
  }
}

function statusOf(update: any, initial: any): TranscriptToolItem['status'] {
  const raw = String(update?.status ?? initial?.status ?? '').toLowerCase();
  if (raw === 'completed' || raw === 'complete' || raw === 'success') return 'completed';
  if (raw === 'failed' || raw === 'error') return 'failed';
  if (raw === 'interrupted' || raw === 'cancelled' || raw === 'canceled') return 'interrupted';
  if (raw === 'pending' || raw === 'running' || raw === 'in_progress') return 'running';
  return update ? 'completed' : initial ? 'running' : 'unknown';
}

function textFromToolContent(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const item of content) {
    const entry = item as any;
    const nested = entry?.content;
    if (typeof entry?.text === 'string') parts.push(entry.text);
    else if (typeof nested?.text === 'string') parts.push(nested.text);
    else if (typeof entry?.content === 'string') parts.push(entry.content);
  }
  return parts.length ? parts.join('\n') : null;
}

function safeRelativePath(path: unknown, workingDirectory: string | null): string | null {
  if (typeof path !== 'string' || !path) return null;
  let value = path;
  const cwd = workingDirectory?.replace(/\/+$/, '');
  if (cwd && value === cwd) value = '.';
  else if (cwd && value.startsWith(`${cwd}/`)) value = value.slice(cwd.length + 1);
  else if (value.startsWith('/')) value = basename(value);
  value = normalize(value).replace(/^\.\//, '');
  if (value === '..' || value.startsWith('../') || value.includes('/../')) value = basename(value);
  return value || basename(String(path));
}

function toolMeta(object: any) {
  return object?._meta ?? object?.meta ?? {};
}

function inferenceName(initial: any, update: any, fallback: unknown) {
  return toolMeta(initial)['cognition.ai/inferenceToolName'] ?? toolMeta(update)['cognition.ai/inferenceToolName'] ?? (typeof fallback === 'string' ? fallback : null);
}

function toolItem(toolCallId: string, initial: any, update: any, fallback: any, workingDirectory: string | null): TranscriptToolItem {
  const rawInput = initial?.rawInput ?? fallback?.arguments ?? {};
  const pathValues = [
    ...(Array.isArray(initial?.locations) ? initial.locations.map((loc: any) => loc?.path) : []),
    ...(Array.isArray(update?.content) ? update.content.filter((item: any) => item?.type === 'diff').map((item: any) => item.path) : []),
    rawInput.file_path,
    rawInput.path,
  ];
  const paths = [...new Set(pathValues.map((path) => safeRelativePath(path, workingDirectory)).filter((path): path is string => Boolean(path)))].slice(0, 8);
  const commandText = typeof rawInput.command === 'string'
    ? rawInput.command
    : textFromToolContent(initial?.content) && toolMeta(Array.isArray(initial?.content) ? initial.content[0]?.content : null)['cognition.ai/preview_is_shell_command']
      ? textFromToolContent(initial?.content)
      : null;
  const command = bounded(commandText, 400);
  const output = bounded(textFromToolContent(update?.content), 2000);
  return {
    toolCallId,
    title: String(initial?.title ?? update?.title ?? fallback?.name ?? toolCallId).slice(0, 200),
    kind: String(initial?.kind ?? update?.kind ?? 'other'),
    status: statusOf(update, initial),
    inferenceToolName: inferenceName(initial, update, fallback?.name),
    paths,
    commandPreview: command.text,
    outputPreview: output.text,
    truncated: command.truncated || output.truncated,
  };
}

function modelFromMetadata(metadata: any) {
  if (typeof metadata?.generation_model === 'string') return metadata.generation_model;
  if (typeof metadata?.model === 'string') return metadata.model;
  const dimensions = Array.isArray(metadata?.response_dimensions) ? metadata.response_dimensions : [];
  const model = dimensions.find((item: any) => item?.uid === 'model')?.kind?.Metric?.value;
  return typeof model === 'string' ? model : null;
}

export function readSessionTranscript(dbPath: string, sessionId: string, opts: { limit?: number; includeThinking?: boolean; aroundNodeId?: number; nowSec?: number } = {}): SessionTranscript | null {
  if (!existsSync(dbPath) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(sessionId)) return null;
  const limit = Math.max(1, Math.min(500, Math.floor(Number(opts.limit ?? 80) || 80)));
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const sessionCols = tableColumns(db, 'sessions');
    const optional = (name: string) => sessionCols.has(name) ? name : `NULL AS ${name}`;
    const session = db.prepare(`SELECT id, title, model, ${optional('agent_mode')}, ${optional('working_directory')}, created_at, last_activity_at FROM sessions WHERE id = ?`).get(sessionId) as any;
    if (!session) return null;
    const nodeCols = tableColumns(db, 'message_nodes');
    const metadataSelect = nodeCols.has('metadata') ? 'metadata' : 'NULL AS metadata';
    const total = db.prepare('SELECT COUNT(*) AS count FROM message_nodes WHERE session_id = ?').get(sessionId) as any;
    let rows: any[];
    if (opts.aroundNodeId != null && Number.isFinite(Number(opts.aroundNodeId))) {
      const width = Math.max(1, limit);
      const start = Math.max(0, Math.floor(Number(opts.aroundNodeId)) - Math.floor(width / 2));
      rows = db.prepare(`SELECT node_id, created_at, chat_message, ${metadataSelect} FROM message_nodes
        WHERE session_id = ? AND node_id BETWEEN ? AND ? AND json_extract(chat_message, '$.role') IN ('user', 'assistant')
        ORDER BY node_id ASC LIMIT ?`).all(sessionId, start, start + width - 1, width) as any[];
    } else {
      rows = db.prepare(`SELECT node_id, created_at, chat_message, ${metadataSelect} FROM message_nodes
        WHERE session_id = ? AND json_extract(chat_message, '$.role') IN ('user', 'assistant')
        ORDER BY node_id DESC LIMIT ?`).all(sessionId, limit) as any[];
      rows.reverse();
    }
    const deduped = new Map<string, any>();
    for (const row of rows) {
      const parsed = parseJson(row.chat_message) ?? {};
      const messageId = String(parsed.message_id ?? `node-${row.node_id}`);
      const prior = deduped.get(messageId);
      if (!prior || Number(row.node_id) >= Number(prior.node_id)) deduped.set(messageId, row);
    }
    const selectedRows = [...deduped.values()].sort((a, b) => Number(a.node_id) - Number(b.node_id));
    const parsedRows = selectedRows.map((row) => ({ row, parsed: parseJson(row.chat_message) ?? {} }));
    const toolIds = [...new Set(parsedRows.flatMap(({ parsed }) => Array.isArray(parsed.tool_calls) ? parsed.tool_calls.map((tool: any) => String(tool?.id ?? '')).filter(Boolean) : []))];
    const toolStates = new Map<string, any>();
    if (toolIds.length && tableExists(db, 'tool_call_state')) {
      const placeholders = toolIds.map(() => '?').join(',');
      for (const state of db.prepare(`SELECT tool_call_id, tool_call_json, tool_call_update_json FROM tool_call_state WHERE session_id = ? AND tool_call_id IN (${placeholders})`).all(sessionId, ...toolIds) as any[]) {
        toolStates.set(String(state.tool_call_id), state);
      }
    }
    const workingDirectory = session.working_directory ?? null;
    const messages = parsedRows.map(({ row, parsed }) => {
      const embeddedMetadata = parsed.metadata && typeof parsed.metadata === 'object' ? parsed.metadata : {};
      const rowMetadata = parseJson(row.metadata);
      const metadata = { ...(rowMetadata && typeof rowMetadata === 'object' ? rowMetadata : {}), ...embeddedMetadata };
      const metrics = metadata.metrics && typeof metadata.metrics === 'object' ? metadata.metrics : {};
      const text = bounded(textFromContent(parsed.content), 20_000);
      const thinking = opts.includeThinking ? bounded(parsed.thinking?.thinking, 2000) : { text: null, truncated: false };
      const embeddedTools = metadata.extensions?.['chisel/tool_call_content'] && typeof metadata.extensions['chisel/tool_call_content'] === 'object' ? metadata.extensions['chisel/tool_call_content'] : {};
      const tools = (Array.isArray(parsed.tool_calls) ? parsed.tool_calls : []).map((fallback: any) => {
        const id = String(fallback?.id ?? '');
        const state = toolStates.get(id);
        const initial = parseJson(state?.tool_call_json) ?? embeddedTools[id] ?? null;
        const update = parseJson(state?.tool_call_update_json) ?? null;
        return toolItem(id, initial, update, fallback, workingDirectory);
      }).filter((tool: TranscriptToolItem) => tool.toolCallId);
      return {
        nodeId: Number(row.node_id),
        messageId: String(parsed.message_id ?? `node-${row.node_id}`),
        role: parsed.role === 'user' ? 'user' as const : 'assistant' as const,
        createdAt: Number(row.created_at),
        text: text.text ?? '',
        thinking: thinking.text,
        model: modelFromMetadata(metadata),
        finishReason: metadata.finish_reason ?? parsed.finish_reason ?? null,
        inputTokens: finiteNumber(metrics.input_tokens),
        outputTokens: finiteNumber(metrics.output_tokens),
        cacheReadTokens: finiteNumber(metrics.cache_read_tokens),
        tps: positiveNumber(metrics.tokens_per_sec),
        ttftMs: positiveNumber(metrics.ttft_ms) ?? positiveNumber(metrics.time_to_first_token_ms) ?? positiveNumber(metrics.first_token_ms),
        tools,
        truncated: text.truncated || thinking.truncated,
      };
    });
    const subagents = tableExists(db, 'subagent_heads')
      ? (db.prepare('SELECT agent_id, chain_node_id, updated_at FROM subagent_heads WHERE session_id = ? ORDER BY updated_at DESC').all(sessionId) as any[]).map((row) => ({
        agentId: String(row.agent_id),
        chainNodeId: Number(row.chain_node_id),
        updatedAt: Number(row.updated_at),
        active: nowSec - Number(row.updated_at) <= 120,
      }))
      : [];
    return {
      sessionId,
      title: session.title ?? null,
      model: session.model ?? null,
      agentMode: session.agent_mode ?? null,
      workingDirectory,
      createdAt: finiteNumber(session.created_at),
      lastActivityAt: finiteNumber(session.last_activity_at),
      totalMessages: Number(total?.count ?? 0),
      messages,
      subagents,
      truncated: opts.aroundNodeId != null || rows.length >= limit,
    };
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch {
    }
  }
}
