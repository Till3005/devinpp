import { DatabaseSync } from 'node:sqlite';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readPassiveMetrics, type PassiveMetrics } from './passive-metrics.ts';

export interface ProjectUsageRow {
  project: string;
  sessions: number;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheHitPct: number | null;
  subagents: number;
  lastActivityAt: number | null;
  models: string[];
}

export interface ToolUsageRow {
  kind: 'execute' | 'read' | 'edit' | 'search' | 'fetch' | 'switch_mode' | 'other';
  total: number;
  completed: number;
  failed: number;
  running: number;
}

export interface LatencyPercentiles {
  samples: number;
  ttftP50Ms: number | null;
  ttftP95Ms: number | null;
  tpsP50: number | null;
  tpsP95: number | null;
  finishReasons: Record<string, number>;
}

export interface StorageReport {
  dbBytes: number;
  walBytes: number;
  logsBytes: number;
  summariesBytes: number;
  totalBytes: number;
  largestSessions: Array<{ sessionId: string; title: string | null; workingDirectory: string | null; nodes: number; bytes: number }>;
  advice: string[];
}

export interface LocalAnalytics {
  generatedAt: string;
  projects: ProjectUsageRow[];
  tools: ToolUsageRow[];
  subagents: { total: number; sessionsWithSubagents: number; activeRecent: number };
  latency: LatencyPercentiles;
  storage: StorageReport;
}

export function percentile(values: number[], p: number): number | null {
  const clean = values.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!clean.length || p < 0 || p > 100) return null;
  const index = Math.ceil((p / 100) * clean.length) - 1;
  return clean[Math.max(0, Math.min(clean.length - 1, index))];
}

function fileSize(path: string) {
  try { return statSync(path).size; } catch { return 0; }
}

function directFileBytes(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => {
      if (!entry.isFile()) return sum;
      try { return sum + statSync(join(dir, entry.name)).size; } catch { return sum; }
    }, 0);
  } catch {
    return 0;
  }
}

function tableExists(db: DatabaseSync, table: string) {
  try {
    return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) != null;
  } catch {
    return false;
  }
}

function stamp(paths: string[]) {
  return paths.map((path) => {
    try { const st = statSync(path); return `${st.mtimeMs}:${st.size}`; } catch { return '0'; }
  }).join('|');
}

function mergeCount(target: Record<string, number>, source: Record<string, number>) {
  for (const [key, value] of Object.entries(source)) target[key] = (target[key] ?? 0) + value;
}

function canonicalToolKind(kind: unknown): ToolUsageRow['kind'] {
  const value = String(kind ?? 'other');
  if (value === 'execute') return 'execute';
  if (value === 'read') return 'read';
  if (value === 'edit') return 'edit';
  if (value === 'search') return 'search';
  if (value === 'fetch') return 'fetch';
  if (value === 'switch_mode') return 'switch_mode';
  return 'other';
}

let analyticsCache: { key: string; at: number; report: LocalAnalytics } | null = null;
let largestCache = new Map<string, { at: number; rows: StorageReport['largestSessions'] }>();

function readLargestSessions(db: DatabaseSync, dbPath: string): StorageReport['largestSessions'] {
  const key = `${dbPath}|${stamp([dbPath, `${dbPath}-wal`])}`;
  const cached = largestCache.get(key);
  if (cached && Date.now() - cached.at < 60_000) return cached.rows;
  const rows = (db.prepare(`SELECT m.session_id, COUNT(*) AS nodes, SUM(length(m.chat_message)) AS bytes,
      s.title, s.working_directory
    FROM message_nodes m LEFT JOIN sessions s ON s.id = m.session_id
    GROUP BY m.session_id ORDER BY bytes DESC LIMIT 8`).all() as any[]).map((row) => ({
    sessionId: String(row.session_id),
    title: row.title ?? null,
    workingDirectory: row.working_directory ?? null,
    nodes: Number(row.nodes ?? 0),
    bytes: Number(row.bytes ?? 0),
  }));
  largestCache.set(key, { at: Date.now(), rows });
  if (largestCache.size > 20) largestCache = new Map([...largestCache.entries()].slice(-10));
  return rows;
}

export function readLocalAnalytics(dbPath: string, opts: { passiveMetrics?: Map<string, PassiveMetrics>; cliDir?: string; includeSessionBytes?: boolean; nowSec?: number } = {}): LocalAnalytics {
  const includeSessionBytes = opts.includeSessionBytes !== false;
  const key = `${dbPath}|${stamp([dbPath, `${dbPath}-wal`])}|${includeSessionBytes ? 1 : 0}`;
  const useSharedCache = !opts.passiveMetrics && !opts.cliDir && opts.nowSec == null;
  if (useSharedCache && analyticsCache?.key === key && Date.now() - analyticsCache.at < 30_000) return analyticsCache.report;
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const cliDir = opts.cliDir ?? dirname(dbPath);
  const passiveMetrics = opts.passiveMetrics ?? readPassiveMetrics(dbPath);
  const projects: ProjectUsageRow[] = [];
  const toolsByKind = new Map<ToolUsageRow['kind'], ToolUsageRow>();
  const subagents = { total: 0, sessionsWithSubagents: 0, activeRecent: 0 };
  const finishReasons: Record<string, number> = {};
  const ttft: number[] = [];
  const tps: number[] = [];
  for (const metrics of passiveMetrics.values()) {
    ttft.push(...metrics.ttftSamplesMs);
    tps.push(...metrics.tpsSamples);
    mergeCount(finishReasons, metrics.finishReasons);
  }
  let dbBytes = 0;
  let walBytes = 0;
  let largestSessions: StorageReport['largestSessions'] = [];
  if (existsSync(dbPath)) {
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const sessionCols = new Set((db.prepare('PRAGMA table_info(sessions)').all() as any[]).map((row) => String(row.name)));
      const optional = (name: string) => sessionCols.has(name) ? name : `NULL AS ${name}`;
      const sessionRows = db.prepare(`SELECT id, ${optional('working_directory')}, ${optional('model')}, ${optional('last_activity_at')} FROM sessions${sessionCols.has('hidden') ? ' WHERE hidden = 0' : ''}`).all() as any[];
      const subagentBySession = new Map<string, number>();
      if (tableExists(db, 'subagent_heads')) {
        for (const row of db.prepare('SELECT session_id, COUNT(*) AS count, MAX(updated_at) AS latest, SUM(CASE WHEN updated_at >= ? THEN 1 ELSE 0 END) AS recent FROM subagent_heads GROUP BY session_id').all(nowSec - 120) as any[]) {
          subagentBySession.set(String(row.session_id), Number(row.count ?? 0));
          subagents.total += Number(row.count ?? 0);
          subagents.sessionsWithSubagents += 1;
          subagents.activeRecent += Number(row.recent ?? 0);
        }
      }
      const byProject = new Map<string, ProjectUsageRow>();
      for (const row of sessionRows) {
        const id = String(row.id);
        const project = row.working_directory ? String(row.working_directory) : '(unknown)';
        const metrics = passiveMetrics.get(id);
        const current = byProject.get(project) ?? {
          project,
          sessions: 0,
          turns: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheHitPct: null,
          subagents: 0,
          lastActivityAt: null,
          models: [],
        };
        current.sessions += 1;
        current.turns += metrics?.assistantTurns ?? 0;
        current.inputTokens += metrics?.inputTokens ?? 0;
        current.outputTokens += metrics?.outputTokens ?? 0;
        current.cacheReadTokens += metrics?.cacheReadTokens ?? 0;
        current.subagents += subagentBySession.get(id) ?? 0;
        current.lastActivityAt = Math.max(Number(current.lastActivityAt ?? 0), Number(row.last_activity_at ?? 0)) || null;
        if (row.model && !current.models.includes(String(row.model))) current.models.push(String(row.model));
        for (const usage of metrics?.modelUsage ?? []) {
          if (usage.model && usage.model !== 'unknown' && !current.models.includes(usage.model)) current.models.push(usage.model);
        }
        byProject.set(project, current);
      }
      for (const row of byProject.values()) {
        const denominator = row.inputTokens + row.cacheReadTokens;
        row.cacheHitPct = denominator > 0 ? row.cacheReadTokens / denominator * 100 : null;
        row.models.sort();
      }
      projects.push(...[...byProject.values()].sort((a, b) => (b.inputTokens + b.cacheReadTokens) - (a.inputTokens + a.cacheReadTokens)));
      if (tableExists(db, 'tool_call_state')) {
        for (const row of db.prepare(`SELECT COALESCE(json_extract(tool_call_json, '$.kind'), 'other') AS kind,
          COUNT(*) AS total,
          SUM(CASE WHEN json_extract(tool_call_update_json, '$.status') IN ('completed', 'complete', 'success') THEN 1 ELSE 0 END) AS completed,
          SUM(CASE WHEN json_extract(tool_call_update_json, '$.status') IN ('failed', 'error') THEN 1 ELSE 0 END) AS failed,
          SUM(CASE WHEN tool_call_update_json IS NULL THEN 1 ELSE 0 END) AS running
          FROM tool_call_state GROUP BY COALESCE(json_extract(tool_call_json, '$.kind'), 'other')`).all() as any[]) {
          const kind = canonicalToolKind(row.kind);
          const current = toolsByKind.get(kind) ?? { kind, total: 0, completed: 0, failed: 0, running: 0 };
          current.total += Number(row.total ?? 0);
          current.completed += Number(row.completed ?? 0);
          current.failed += Number(row.failed ?? 0);
          current.running += Number(row.running ?? 0);
          toolsByKind.set(kind, current);
        }
      }
      if (includeSessionBytes) largestSessions = readLargestSessions(db, dbPath);
      dbBytes = fileSize(dbPath);
      walBytes = fileSize(`${dbPath}-wal`);
    } catch {
    } finally {
      try { db?.close(); } catch {
      }
    }
  }
  const logsBytes = directFileBytes(join(cliDir, 'logs'));
  const summariesBytes = directFileBytes(join(cliDir, 'summaries'));
  const totalBytes = dbBytes + walBytes + logsBytes + summariesBytes;
  const advice: string[] = [];
  if (walBytes > 512 * 1024 * 1024) advice.push('sessions.db WAL is large; let Devin checkpoint it while closed before considering cleanup.');
  if (largestSessions[0] && largestSessions[0].bytes > 128 * 1024 * 1024) advice.push(`largest session ${largestSessions[0].sessionId} stores over 128 MB of message JSON; export then delete stale sessions only through official Devin controls.`);
  if (logsBytes + summariesBytes > 512 * 1024 * 1024) advice.push('CLI logs/summaries are large; rotate old files rather than editing sessions.db.');
  const report: LocalAnalytics = {
    generatedAt: new Date().toISOString(),
    projects,
    tools: [...toolsByKind.values()].sort((a, b) => b.total - a.total),
    subagents,
    latency: {
      samples: ttft.length,
      ttftP50Ms: percentile(ttft, 50),
      ttftP95Ms: percentile(ttft, 95),
      tpsP50: percentile(tps, 50),
      tpsP95: percentile(tps, 95),
      finishReasons,
    },
    storage: { dbBytes, walBytes, logsBytes, summariesBytes, totalBytes, largestSessions, advice },
  };
  if (useSharedCache) analyticsCache = { key, at: Date.now(), report };
  return report;
}
