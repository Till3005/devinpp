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
  avgTps: number | null;
  latestTps: number | null;
  modelUsage: PassiveModelUsage[];
  modelUsage24h: PassiveModelUsage[];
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
  const modelUsageMap = new Map<string, PassiveModelUsage>();
  const modelUsage24hMap = new Map<string, PassiveModelUsage>();
  const cutoff24h = nowSec - 86400;
  for (const message of operationalAssistants) {
    addModelUsage(modelUsageMap, message);
    if (message.createdAt >= cutoff24h) addModelUsage(modelUsage24hMap, message);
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
    avgTps: weightedSeconds > 0 ? timedOutput / weightedSeconds : null,
    latestTps: numberOrNull(operationalAssistants.at(-1)?.metrics?.tokens_per_sec),
    modelUsage: [...modelUsageMap.values()],
    modelUsage24h: [...modelUsage24hMap.values()],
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
  const ids = [...new Set(sessionIds.filter(Boolean))];
  if (!existsSync(dbPath) || !ids.length) return out;
  const key = ['recent', dbPath, `${dbPath}-wal`, `${dbPath}-shm`].map((path) => {
    if (path === 'recent') return path;
    try { const st = statSync(path); return `${st.mtimeMs}:${st.size}`; } catch { return '0'; }
  }).join('|') + `:${ids.join(',')}:${Math.floor(nowSec / 5)}`;
  if (recentBurnCache && recentBurnCache.key === key && Date.now() - recentBurnCache.at < 5_000) return recentBurnCache.metrics;
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const placeholders = ids.map(() => '?').join(',');
    const rows = db.prepare(`SELECT ${PASSIVE_ROW_PROJECTION} FROM message_nodes WHERE created_at >= ? AND session_id IN (${placeholders}) ORDER BY session_id, node_id`).all(nowSec - windowSec, ...ids) as unknown as PassiveMessageRow[];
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
  CASE WHEN json_valid(chat_message) THEN CASE WHEN json_type(chat_message) = 'object' THEN 1 ELSE 0 END ELSE 0 END valid,
  CASE WHEN json_valid(chat_message) THEN json_extract(chat_message, '$.message_id') END message_id,
  CASE WHEN json_valid(chat_message) THEN json_extract(chat_message, '$.role') END role,
  CASE WHEN json_valid(chat_message) THEN CASE WHEN json_type(chat_message, '$.metadata.metrics') = 'object' THEN json_extract(chat_message, '$.metadata.metrics') END END metrics,
  CASE WHEN json_valid(chat_message) THEN json_extract(chat_message, '$.metadata.finish_reason') END finish_reason,
  CASE WHEN json_valid(chat_message) THEN json_extract(chat_message, '$.metadata.generation_model') END generation_model,
  CASE WHEN json_valid(COALESCE(metadata, '{}')) THEN json_extract(metadata, '$.num_tokens_preceding') END num_tokens_preceding,
  CASE WHEN json_valid(COALESCE(metadata, '{}')) THEN json_extract(metadata, '$.summarized_from') END summarized_from
`;

let recentBurnCache: { at: number; key: string; metrics: Map<string, BurnWindowMetrics> } | null = null;

let cache: { at: number; key: string; metrics: Map<string, PassiveMetrics> } | null = null;

export function readPassiveMetrics(dbPath: string) {
  if (!existsSync(dbPath)) return new Map<string, PassiveMetrics>();
  const key = [dbPath, `${dbPath}-wal`, `${dbPath}-shm`].map((path) => { try { const st = statSync(path); return `${st.mtimeMs}:${st.size}`; } catch { return '0'; } }).join('|');
  if (cache && cache.key === key && Date.now() - cache.at < 10_000) return cache.metrics;
  const out = new Map<string, PassiveMetrics>();
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare(`SELECT ${PASSIVE_ROW_PROJECTION} FROM message_nodes ORDER BY session_id, node_id`).all() as unknown as PassiveMessageRow[];
    db.close();
    const grouped = new Map<string, PassiveMessageRow[]>();
    for (const row of rows) {
      const id = String(row.session_id ?? '');
      if (!grouped.has(id)) grouped.set(id, []);
      grouped.get(id)!.push(row);
    }
    for (const [id, sessionRows] of grouped) out.set(id, analyzePassiveMessages(sessionRows));
  } catch {
    return new Map<string, PassiveMetrics>();
  }
  cache = { at: Date.now(), key, metrics: out };
  return out;
}
