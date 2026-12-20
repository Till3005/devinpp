import { DatabaseSync } from 'node:sqlite';
import { existsSync, statSync } from 'node:fs';

export interface PassiveMessageRow {
  session_id?: string;
  node_id: number;
  created_at: number;
  valid: number;
  message_id?: string | null;
  role?: string | null;
  metrics?: string | null;
  finish_reason?: string | null;
  generation_model?: string | null;
  num_tokens_preceding?: number | string | null;
  summarized_from?: number | string | null;
}

export interface PassiveMetrics {
  compactionRounds: number;
  preCompactionTokens: number | null;
  postCompactionTokens: number | null;
  reclaimedTokens: number | null;
  postCompactionCompleteTurns: number;
  postCompactionOutputTokens: number;
  maxContextTokens: number | null;
  assistantTurns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  ttftSamplesMs: number[];
  tpsSamples: number[];
  finishReasons: Record<string, number>;
  avgTps: number | null;
  latestTps: number | null;
  modelUsage: PassiveModelUsage[];
  modelUsage24h: PassiveModelUsage[];
  days: Record<string, { turns: number; input: number; output: number; cache: number }>;
  recent10m: BurnWindowMetrics;
}

export interface PassiveModelUsage {
  model: string;
  assistantTurns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

export interface BurnWindowMetrics {
  windowSec: number;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  tokensPerMin: number | null;
  outputTokensPerMin: number | null;
  firstAt: number | null;
  latestAt: number | null;
  active: boolean;
}

interface ParsedMessage {
  nodeId: number;
  createdAt: number;
  messageId: string;
  role: string;
  metrics: Record<string, any> | null;
  finishReason: string | null;
  generationModel: string | null;
  numTokensPreceding: number | null;
  summarizedFrom: number | null;
}

function parseJson(text: string | null | undefined) {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

function numberOrNull(value: any) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function contextTokens(message: ParsedMessage) {
  return numberOrNull(message.metrics?.context_input_tokens)
    ?? numberOrNull(message.metrics?.input_tokens)
    ?? message.numTokensPreceding;
}

export function analyzePassiveMessages(rows: PassiveMessageRow[], nowSec = Math.floor(Date.now() / 1000)): PassiveMetrics {
  const byMessageId = new Map<string, ParsedMessage>();
  for (const row of rows) {
    if (!row.valid) continue;
    const metrics = parseJson(row.metrics);
    const parsed: ParsedMessage = {
      nodeId: Number(row.node_id),
      createdAt: Number(row.created_at),
      messageId: String(row.message_id ?? `node-${row.node_id}`),
      role: String(row.role ?? ''),
      metrics: metrics && typeof metrics === 'object' ? metrics : null,
      finishReason: row.finish_reason ?? null,
      generationModel: row.generation_model ? String(row.generation_model) : null,
      numTokensPreceding: numberOrNull(row.num_tokens_preceding),
      summarizedFrom: numberOrNull(row.summarized_from),
    };
    const prior = byMessageId.get(parsed.messageId);
    if (!prior || parsed.nodeId >= prior.nodeId) byMessageId.set(parsed.messageId, parsed);
  }
  const messages = [...byMessageId.values()].sort((a, b) => a.nodeId - b.nodeId);
  const compactionMessages = messages.filter((m) => m.summarizedFrom != null);
  const compactionRounds = new Set(compactionMessages.map((m) => m.summarizedFrom)).size;
  const latestCompaction = compactionMessages.at(-1);
  const source = latestCompaction ? messages.find((m) => m.nodeId === latestCompaction.summarizedFrom) : undefined;
  const postBoundary = latestCompaction ? Math.max(...compactionMessages.filter((m) => m.summarizedFrom === latestCompaction.summarizedFrom).map((m) => m.nodeId)) : -1;
  const operationalAssistants = messages.filter((m) => m.role === 'assistant' && m.summarizedFrom == null && m.metrics);
  const postCompactionAssistants = latestCompaction ? operationalAssistants.filter((m) => m.nodeId > postBoundary) : [];
  const preCompactionTokens = source ? contextTokens(source) : null;
  const postCompactionTokens = postCompactionAssistants.length ? contextTokens(postCompactionAssistants[0]) : null;
  const contextValues = messages.map(contextTokens).filter((n): n is number => n != null);
  const outputTokens = operationalAssistants.reduce((n, m) => n + (numberOrNull(m.metrics?.output_tokens) ?? 0), 0);
  const inputTokens = operationalAssistants.reduce((n, m) => n + (numberOrNull(m.metrics?.input_tokens) ?? 0), 0);
  const cacheReadTokens = operationalAssistants.reduce((n, m) => n + (numberOrNull(m.metrics?.cache_read_tokens) ?? 0), 0);
  const timed = operationalAssistants.filter((m) => Number(m.metrics?.tokens_per_sec) > 0 && Number(m.metrics?.output_tokens) > 0);
  const timedOutput = timed.reduce((n, m) => n + Number(m.metrics!.output_tokens), 0);
  const weightedSeconds = timed.reduce((n, m) => n + Number(m.metrics!.output_tokens) / Number(m.metrics!.tokens_per_sec), 0);
  const windowSec = 600;
  const windowRows = operationalAssistants.filter((m) => m.createdAt >= nowSec - windowSec);
  const windowInput = windowRows.reduce((n, m) => n + (numberOrNull(m.metrics?.input_tokens) ?? 0), 0);
  const windowOutput = windowRows.reduce((n, m) => n + (numberOrNull(m.metrics?.output_tokens) ?? 0), 0);
  const windowCache = windowRows.reduce((n, m) => n + (numberOrNull(m.metrics?.cache_read_tokens) ?? 0), 0);
  const windowCacheCreation = windowRows.reduce((n, m) => n + (numberOrNull(m.metrics?.cache_creation_tokens) ?? 0), 0);
  const addModelUsage = (map: Map<string, PassiveModelUsage>, message: ParsedMessage) => {
    const key = message.generationModel ?? 'unknown';
    const row = map.get(key) ?? { model: key, assistantTurns: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
    row.assistantTurns += 1;
    row.inputTokens += numberOrNull(message.metrics?.input_tokens) ?? 0;
    row.outputTokens += numberOrNull(message.metrics?.output_tokens) ?? 0;
    row.cacheReadTokens += numberOrNull(message.metrics?.cache_read_tokens) ?? 0;
    map.set(key, row);
  };
  const ttftSamplesMs = operationalAssistants
    .map((m) => numberOrNull(m.metrics?.ttft_ms) ?? numberOrNull(m.metrics?.time_to_first_token_ms) ?? numberOrNull(m.metrics?.first_token_ms))
    .filter((n): n is number => n != null && n > 0);
  const tpsSamples = operationalAssistants
    .map((m) => numberOrNull(m.metrics?.tokens_per_sec))
    .filter((n): n is number => n != null && n > 0);
  const finishReasons: Record<string, number> = {};
  for (const message of operationalAssistants) {
    const reason = message.finishReason ?? 'unknown';
    finishReasons[reason] = (finishReasons[reason] ?? 0) + 1;
  }
  const modelUsageMap = new Map<string, PassiveModelUsage>();
  const modelUsage24hMap = new Map<string, PassiveModelUsage>();
  const cutoff24h = nowSec - 86400;
  const days: PassiveMetrics['days'] = {};
  for (const message of operationalAssistants) {
    addModelUsage(modelUsageMap, message);
    if (message.createdAt >= cutoff24h) addModelUsage(modelUsage24hMap, message);
    if (!Number.isFinite(message.createdAt) || message.createdAt <= 0) continue;
    const day = new Date(message.createdAt * 1000).toISOString().slice(0, 10);
    const row = days[day] ??= { turns: 0, input: 0, output: 0, cache: 0 };
    row.turns += 1;
    row.input += numberOrNull(message.metrics?.input_tokens) ?? 0;
    row.output += numberOrNull(message.metrics?.output_tokens) ?? 0;
    row.cache += numberOrNull(message.metrics?.cache_read_tokens) ?? 0;
  }
  const firstAt = windowRows.length ? Math.min(...windowRows.map((m) => m.createdAt)) : null;
  const latestAt = windowRows.length ? Math.max(...windowRows.map((m) => m.createdAt)) : null;
  const elapsedSec = firstAt == null ? null : Math.min(windowSec, Math.max(60, nowSec - firstAt));
  const totalTokens = windowInput + windowOutput + windowCache + windowCacheCreation;
  return {
    compactionRounds,
    preCompactionTokens,
    postCompactionTokens,
    reclaimedTokens: preCompactionTokens != null && postCompactionTokens != null ? Math.max(0, preCompactionTokens - postCompactionTokens) : null,
    postCompactionCompleteTurns: postCompactionAssistants.filter((m) => !m.finishReason || m.finishReason === 'stop').length,
    postCompactionOutputTokens: postCompactionAssistants.filter((m) => !m.finishReason || m.finishReason === 'stop').reduce((n, m) => n + (numberOrNull(m.metrics?.output_tokens) ?? 0), 0),
    maxContextTokens: contextValues.length ? Math.max(...contextValues) : null,
    assistantTurns: operationalAssistants.length,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    ttftSamplesMs,
    tpsSamples,
    finishReasons,
    avgTps: weightedSeconds > 0 ? timedOutput / weightedSeconds : null,
    latestTps: numberOrNull(operationalAssistants.at(-1)?.metrics?.tokens_per_sec),
    modelUsage: [...modelUsageMap.values()],
    modelUsage24h: [...modelUsage24hMap.values()],
    days,
    recent10m: {
      windowSec,
      turns: windowRows.length,
      inputTokens: windowInput,
      outputTokens: windowOutput,
      cacheReadTokens: windowCache,
      cacheCreationTokens: windowCacheCreation,
      totalTokens,
      tokensPerMin: elapsedSec ? totalTokens / (elapsedSec / 60) : null,
      outputTokensPerMin: elapsedSec ? windowOutput / (elapsedSec / 60) : null,
      firstAt,
      latestAt,
      active: latestAt != null && nowSec - latestAt <= 120,
    },
  };
}


export function readRecentBurnMetrics(dbPath: string, sessionIds: string[], nowSec = Math.floor(Date.now() / 1000), windowSec = 600) {
  const out = new Map<string, BurnWindowMetrics>();
  let ids = [...new Set(sessionIds.filter(Boolean))];
  if (!existsSync(dbPath) || !ids.length) return out;
  const key = ['recent', dbPath, `${dbPath}-wal`, `${dbPath}-shm`].map((path) => {
    if (path === 'recent') return path;
    try { const st = statSync(path); return `${st.mtimeMs}:${st.size}`; } catch { return '0'; }
  }).join('|') + `:${ids.join(',')}:${Math.floor(nowSec / 10)}`;
  if (recentBurnCache && recentBurnCache.key === key && Date.now() - recentBurnCache.at < 15_000) return recentBurnCache.metrics;
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const sessionColumns = passiveTableColumns(db, 'sessions');
    if (sessionColumns.has('last_activity_at')) {
      const activePlaceholders = ids.map(() => '?').join(',');
      const activeRows = db.prepare(`SELECT id FROM sessions WHERE id IN (${activePlaceholders}) AND (last_activity_at IS NULL OR last_activity_at >= ?)`).all(...ids, nowSec - windowSec - 60) as Array<{ id?: string }>;
      const activeIds = new Set(activeRows.map((row) => String(row.id ?? '')));
      const knownRows = db.prepare(`SELECT id FROM sessions WHERE id IN (${activePlaceholders})`).all(...ids) as Array<{ id?: string }>;
      const knownIds = new Set(knownRows.map((row) => String(row.id ?? '')));
      ids = ids.filter((id) => activeIds.has(id) || !knownIds.has(id));
      if (!ids.length) {
        db.close();
        recentBurnCache = { at: Date.now(), key, metrics: out };
        return out;
      }
    }
    const placeholders = ids.map(() => '?').join(',');
    const rows = projectPassiveRows(db.prepare(`SELECT ${PASSIVE_ROW_PROJECTION} FROM message_nodes WHERE created_at >= ? AND session_id IN (${placeholders}) ORDER BY session_id, node_id`).all(nowSec - windowSec, ...ids) as unknown as RawPassiveRow[]);
    db.close();
    const grouped = new Map<string, PassiveMessageRow[]>();
    for (const row of rows) {
      const id = String(row.session_id ?? '');
      if (!grouped.has(id)) grouped.set(id, []);
      grouped.get(id)!.push(row);
    }
    for (const [id, sessionRows] of grouped) out.set(id, analyzePassiveMessages(sessionRows, nowSec).recent10m);
  } catch {
    return new Map<string, BurnWindowMetrics>();
  }
  recentBurnCache = { at: Date.now(), key, metrics: out };
  return out;
}

const PASSIVE_ROW_PROJECTION = `
  session_id,
  node_id,
  created_at,
  CASE WHEN json_valid(chat_message) THEN CASE WHEN json_type(chat_message) = 'object' THEN json_extract(chat_message, '$.message_id', '$.role', '$.metadata.metrics', '$.metadata.finish_reason', '$.metadata.generation_model') END END payload,
  CASE WHEN json_valid(COALESCE(metadata, '{}')) THEN json_extract(metadata, '$.num_tokens_preceding', '$.summarized_from') END meta_payload
`;

interface RawPassiveRow {
  session_id?: string;
  node_id: number;
  created_at: number;
  payload: string | null;
  meta_payload: string | null;
}

function projectPassiveRow(raw: RawPassiveRow): PassiveMessageRow {
  const row: PassiveMessageRow = {
    session_id: raw.session_id,
    node_id: raw.node_id,
    created_at: raw.created_at,
    valid: raw.payload != null ? 1 : 0,
  };
  if (raw.payload != null) {
    const payload = parseJson(raw.payload);
    if (Array.isArray(payload)) {
      row.message_id = payload[0] == null ? null : typeof payload[0] === 'string' ? payload[0] : JSON.stringify(payload[0]);
      row.role = payload[1] == null ? null : typeof payload[1] === 'string' ? payload[1] : JSON.stringify(payload[1]);
      row.metrics = payload[2] != null && typeof payload[2] === 'object' && !Array.isArray(payload[2]) ? JSON.stringify(payload[2]) : null;
      row.finish_reason = payload[3] == null ? null : typeof payload[3] === 'string' ? payload[3] : JSON.stringify(payload[3]);
      row.generation_model = payload[4] == null ? null : typeof payload[4] === 'string' ? payload[4] : JSON.stringify(payload[4]);
    }
  }
  if (raw.meta_payload != null) {
    const metaPayload = parseJson(raw.meta_payload);
    if (Array.isArray(metaPayload)) {
      row.num_tokens_preceding = metaPayload[0] ?? null;
      row.summarized_from = metaPayload[1] ?? null;
    }
  }
  return row;
}

function projectPassiveRows(rawRows: RawPassiveRow[]): PassiveMessageRow[] {
  return rawRows.map(projectPassiveRow);
}

let recentBurnCache: { at: number; key: string; metrics: Map<string, BurnWindowMetrics> } | null = null;

let cache: { at: number; key: string; metrics: Map<string, PassiveMetrics> } | null = null;
const perSessionCache = new Map<string, { sig: string; metrics: PassiveMetrics }>();

function refreshCachedPassiveMetrics(metrics: PassiveMetrics, nowSec: number): PassiveMetrics {
  const recent = { ...metrics.recent10m };
  if (recent.latestAt == null || recent.latestAt < nowSec - recent.windowSec) {
    recent.turns = 0;
    recent.inputTokens = 0;
    recent.outputTokens = 0;
    recent.cacheReadTokens = 0;
    recent.cacheCreationTokens = 0;
    recent.totalTokens = 0;
    recent.tokensPerMin = null;
    recent.outputTokensPerMin = null;
    recent.firstAt = null;
    recent.latestAt = null;
    recent.active = false;
  } else {
    const elapsedSec = recent.firstAt == null ? null : Math.min(recent.windowSec, Math.max(60, nowSec - recent.firstAt));
    recent.tokensPerMin = elapsedSec ? recent.totalTokens / (elapsedSec / 60) : null;
    recent.outputTokensPerMin = elapsedSec ? recent.outputTokens / (elapsedSec / 60) : null;
    recent.active = recent.latestAt != null && nowSec - recent.latestAt <= 120;
  }
  return { ...metrics, recent10m: recent };
}

function passiveTableColumns(db: DatabaseSync, table: string) {
  try {
    return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((row) => String(row.name)));
  } catch {
    return new Set<string>();
  }
}

export function readPassiveMetrics(dbPath: string) {
  if (!existsSync(dbPath)) return new Map<string, PassiveMetrics>();
  const key = [dbPath, `${dbPath}-wal`, `${dbPath}-shm`].map((path) => { try { const st = statSync(path); return `${st.mtimeMs}:${st.size}`; } catch { return '0'; } }).join('|');
  if (cache && cache.key === key && Date.now() - cache.at < 10_000) return cache.metrics;
  const out = new Map<string, PassiveMetrics>();
  const nowSec = Math.floor(Date.now() / 1000);
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const hasSessionsTable = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions'").get();
    if (!hasSessionsTable) {
      const rows = projectPassiveRows(db.prepare(`SELECT ${PASSIVE_ROW_PROJECTION} FROM message_nodes ORDER BY session_id, node_id`).all() as unknown as RawPassiveRow[]);
      db.close();
      db = null;
      const grouped = new Map<string, PassiveMessageRow[]>();
      for (const row of rows) {
        const id = String(row.session_id ?? '');
        if (!grouped.has(id)) grouped.set(id, []);
        grouped.get(id)!.push(row);
      }
      for (const [id, sessionRows] of grouped) out.set(id, analyzePassiveMessages(sessionRows, nowSec));
    } else {
      const sessionColumns = passiveTableColumns(db, 'sessions');
      const hasLastActivity = sessionColumns.has('last_activity_at');
      const sessionRows = db.prepare(hasLastActivity ? 'SELECT id, last_activity_at FROM sessions' : 'SELECT id, NULL AS last_activity_at FROM sessions').all() as any[];
      const lastActivityBySession = new Map(sessionRows.map((row) => [String(row.id), row.last_activity_at]));
      const counts = db.prepare('SELECT session_id, COUNT(*) AS cnt, MAX(node_id) AS max_node_id FROM message_nodes GROUP BY session_id').all() as any[];
      const seen = new Set<string>();
      const statement = db.prepare(`SELECT ${PASSIVE_ROW_PROJECTION} FROM message_nodes WHERE session_id = ? ORDER BY node_id`);
      for (const countRow of counts) {
        const id = String(countRow.session_id ?? '');
        seen.add(id);
        const lastActivityAt = lastActivityBySession.get(id);
        const cnt = Number(countRow.cnt ?? 0);
        const maxNodeId = countRow.max_node_id ?? '';
        const sig = `${lastActivityAt ?? ''}:${cnt}:${maxNodeId}`;
        const recentlyActive = lastActivityAt != null && (nowSec - Number(lastActivityAt)) <= 300;
        const cacheKey = `${dbPath}::${id}`;
        const cached = perSessionCache.get(cacheKey);
        if (cached && cached.sig === sig && !recentlyActive) {
          out.set(id, refreshCachedPassiveMetrics(cached.metrics, nowSec));
          continue;
        }
        const rows = projectPassiveRows(statement.all(id) as unknown as RawPassiveRow[]);
        const metrics = analyzePassiveMessages(rows, nowSec);
        perSessionCache.set(cacheKey, { sig, metrics });
        out.set(id, metrics);
      }
      const prefix = `${dbPath}::`;
      for (const cacheKey of [...perSessionCache.keys()]) {
        if (cacheKey.startsWith(prefix) && !seen.has(cacheKey.slice(prefix.length))) perSessionCache.delete(cacheKey);
      }
      db.close();
      db = null;
    }
  } catch {
    if (db) db.close();
    return new Map<string, PassiveMetrics>();
  }
  cache = { at: Date.now(), key, metrics: out };
  return out;
}
