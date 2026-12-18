import { lstatSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { redactHookSecrets } from './live-hooks.ts';
import { DatabaseSync } from 'node:sqlite';

export interface StorageBucket {
  name: string;
  path: string;
  bytes: number;
  files: number;
  reclaimableBytes: number;
  note: string;
}

export interface StaleLockEntry {
  sessionId: string;
  path: string;
  pid: number | null;
  alive: boolean;
  mtimeMs: number;
}

export interface StorageAuditReport {
  rootDir: string;
  totalBytes: number;
  reclaimableBytes: number;
  sqlite: {
    dbBytes: number;
    walBytes: number;
    shmBytes: number;
    pageSize: number | null;
    pageCount: number | null;
    freelistCount: number | null;
    freelistBytes: number;
  };
  buckets: StorageBucket[];
  staleLocks: StaleLockEntry[];
  oldLogFiles: { count: number; bytes: number; olderThanDays: number };
  topSessions: Array<{ id: string; title: string | null; workingDirectory: string | null; bytes: number; messageCount: number; lastActivityAt: number; locked: boolean }>;
  versions: Array<{ name: string; bytes: number }>;
  generatedAt: string;
}

export interface CleanupResult {
  dryRun: boolean;
  removedLocks: string[];
  removedLogs: string[];
  reclaimedBytes: number;
  skippedActiveLocks: string[];
}

export interface MemoryVaultEntry {
  id: string;
  source: 'memory' | 'parent_summary';
  name: string;
  path: string;
  bytes: number;
  updatedAt: string;
  preview: string;
}

interface FileFootprint {
  bytes: number;
  files: number;
}

interface RegularFileEntry {
  path: string;
  bytes: number;
  mtimeMs: number;
}

export function devinShareRoot() {
  return process.env.DEVINPP_DEVIN_SHARE_DIR ?? join(homedir(), '.local', 'share', 'devin');
}

function lstatSafe(path: string) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

function walkRegularFiles(path: string): RegularFileEntry[] {
  const stat = lstatSafe(path);
  if (!stat || stat.isSymbolicLink()) return [];
  if (stat.isFile()) return [{ path, bytes: stat.size, mtimeMs: stat.mtimeMs }];
  if (!stat.isDirectory()) return [];
  let children: string[] = [];
  try {
    children = readdirSync(path);
  } catch {
    return [];
  }
  return children.flatMap((child) => walkRegularFiles(join(path, child)));
}

interface AuditTreeWalk {
  total: FileFootprint;
  footprints: Map<string, FileFootprint>;
  logFiles: RegularFileEntry[];
}

function copyFootprint(footprint: FileFootprint): FileFootprint {
  return { bytes: footprint.bytes, files: footprint.files };
}

function walkAuditTree(rootDir: string, targetPaths: Set<string>, logDir: string): AuditTreeWalk {
  const footprints = new Map<string, FileFootprint>();
  const logFiles: RegularFileEntry[] = [];
  const walk = (path: string, insideLogs: boolean): FileFootprint => {
    const stat = lstatSafe(path);
    if (!stat || stat.isSymbolicLink()) return { bytes: 0, files: 0 };
    let footprint: FileFootprint;
    if (stat.isFile()) {
      footprint = { bytes: stat.size, files: 1 };
      if (insideLogs) logFiles.push({ path, bytes: stat.size, mtimeMs: stat.mtimeMs });
    } else if (stat.isDirectory()) {
      footprint = { bytes: 0, files: 0 };
      let children: string[] = [];
      try {
        children = readdirSync(path);
      } catch {
        children = [];
      }
      const childInsideLogs = insideLogs || path === logDir;
      for (const child of children) {
        const childFootprint = walk(join(path, child), childInsideLogs);
        footprint.bytes += childFootprint.bytes;
        footprint.files += childFootprint.files;
      }
    } else {
      footprint = { bytes: 0, files: 0 };
    }
    if (targetPaths.has(path)) footprints.set(path, copyFootprint(footprint));
    return footprint;
  };
  return { total: walk(rootDir, false), footprints, logFiles };
}

function fileSize(path: string) {
  const stat = lstatSafe(path);
  return stat?.isFile() && !stat.isSymbolicLink() ? stat.size : 0;
}

function clampRetentionDays(value: number | undefined) {
  const n = Number(value ?? 14);
  return Number.isFinite(n) ? Math.max(1, Math.min(365, Math.floor(n))) : 14;
}

function defaultPidAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as any)?.code === 'EPERM';
  }
}

function inspectLocks(lockDir: string, isPidAlive: (pid: number) => boolean): StaleLockEntry[] {
  const out: StaleLockEntry[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(lockDir);
  } catch {
    return out;
  }
  for (const name of names.sort()) {
    if (!name.endsWith('.lock')) continue;
    const path = join(lockDir, name);
    const stat = lstatSafe(path);
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) continue;
    let pid: number | null = null;
    try {
      const text = readFileSync(path, 'utf8').trim();
      const parsed = Number(text);
      if (Number.isInteger(parsed) && parsed > 0) pid = parsed;
    } catch {
    }
    out.push({
      sessionId: name.slice(0, -5),
      path,
      pid,
      alive: pid == null ? false : isPidAlive(pid),
      mtimeMs: stat.mtimeMs,
    });
  }
  return out;
}

function classifyOldLogFiles(candidates: RegularFileEntry[], retentionDays: number, nowMs: number) {
  const cutoff = nowMs - retentionDays * 86_400_000;
  const files = candidates.filter((file) => file.mtimeMs < cutoff);
  return {
    files,
    count: files.length,
    bytes: files.reduce((sum, file) => sum + file.bytes, 0),
    olderThanDays: retentionDays,
  };
}

function oldLogFiles(logDir: string, retentionDays: number, nowMs: number) {
  return classifyOldLogFiles(walkRegularFiles(logDir), retentionDays, nowMs);
}

function bucket(name: string, path: string, reclaimableBytes: number, note: string, footprint: FileFootprint): StorageBucket {
  return { name, path, bytes: footprint.bytes, files: footprint.files, reclaimableBytes, note };
}

function pragmaNumber(db: DatabaseSync, pragma: 'page_size' | 'page_count' | 'freelist_count') {
  try {
    const row = db.prepare(`PRAGMA ${pragma}`).get() as any;
    const value = Number(row?.[pragma]);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

function tableNames(db: DatabaseSync) {
  try {
    return new Set((db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'virtual table')").all() as any[]).map((row) => String(row.name)));
  } catch {
    return new Set<string>();
  }
}

function columnNames(db: DatabaseSync, table: string) {
  try {
    return new Set((db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as any[]).map((row) => String(row.name)));
  } catch {
    return new Set<string>();
  }
}

function readTopSessions(db: DatabaseSync, lockedIds: Set<string>) {
  try {
    const tables = tableNames(db);
    if (!tables.has('sessions') || !tables.has('message_nodes')) return [];
    const sessionColumns = columnNames(db, 'sessions');
    const nodeColumns = columnNames(db, 'message_nodes');
    if (!sessionColumns.has('id') || !nodeColumns.has('session_id') || !nodeColumns.has('chat_message')) return [];
    const titleExpr = sessionColumns.has('title') ? 's.title' : 'NULL';
    const directoryExpr = sessionColumns.has('working_directory') ? 's.working_directory' : 'NULL';
    const activityExpr = sessionColumns.has('last_activity_at') ? 'MAX(s.last_activity_at)' : '0';
    const rows = db.prepare(`
      SELECT s.id AS id, ${titleExpr} AS title, ${directoryExpr} AS workingDirectory,
             SUM(LENGTH(m.chat_message)) AS bytes, COUNT(*) AS messageCount, ${activityExpr} AS lastActivityAt
      FROM message_nodes m JOIN sessions s ON s.id = m.session_id
      GROUP BY m.session_id
      ORDER BY bytes DESC
      LIMIT 15
    `).all() as any[];
    return rows.map((row) => ({
      id: String(row.id ?? ''),
      title: typeof row.title === 'string' ? row.title : null,
      workingDirectory: typeof row.workingDirectory === 'string' ? row.workingDirectory : null,
      bytes: Number(row.bytes ?? 0),
      messageCount: Number(row.messageCount ?? 0),
      lastActivityAt: Number(row.lastActivityAt ?? 0),
      locked: lockedIds.has(String(row.id ?? '')),
    })).filter((row) => row.id);
  } catch {
    return [];
  }
}

function inspectSqlite(dbPath: string, lockedIds: Set<string>) {
  const result = {
    dbBytes: fileSize(dbPath),
    walBytes: fileSize(`${dbPath}-wal`),
    shmBytes: fileSize(`${dbPath}-shm`),
    pageSize: null as number | null,
    pageCount: null as number | null,
    freelistCount: null as number | null,
    freelistBytes: 0,
    topSessions: [] as StorageAuditReport['topSessions'],
  };
  if (!result.dbBytes) return result;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    result.pageSize = pragmaNumber(db, 'page_size');
    result.pageCount = pragmaNumber(db, 'page_count');
    result.freelistCount = pragmaNumber(db, 'freelist_count');
    result.freelistBytes = result.pageSize != null && result.freelistCount != null ? result.pageSize * result.freelistCount : 0;
    result.topSessions = readTopSessions(db, lockedIds);
  } catch {
  } finally {
    try { db?.close(); } catch {
    }
  }
  return result;
}

function versionEntryPaths(versionsDir: string) {
  const out: Array<{ name: string; path: string }> = [];
  let names: string[] = [];
  try {
    names = readdirSync(versionsDir);
  } catch {
    return out;
  }
  for (const name of names.sort()) {
    const path = join(versionsDir, name);
    const stat = lstatSafe(path);
    if (!stat || stat.isSymbolicLink()) continue;
    out.push({ name, path });
  }
  return out;
}

function inspectVersions(versionsDir: string, footprints: Map<string, FileFootprint>) {
  return versionEntryPaths(versionsDir).map((entry) => ({ name: entry.name, bytes: footprints.get(entry.path)?.bytes ?? 0 }));
}

export function auditDevinStorage(opts: {
  shareDir?: string;
  logRetentionDays?: number;
  isPidAlive?: (pid: number) => boolean;
  nowMs?: number;
} = {}): StorageAuditReport {
  const rootDir = opts.shareDir ?? devinShareRoot();
  const cliDir = join(rootDir, 'cli');
  const dbPath = join(cliDir, 'sessions.db');
  const lockDir = join(cliDir, 'session_locks');
  const logDir = join(cliDir, 'logs');
  const summaryDir = join(cliDir, 'summaries');
  const versionsDir = join(cliDir, '_versions');
  const memoryDir = join(rootDir, 'memory');
  const parentSummaryDir = join(rootDir, 'parent_summaries');
  const nowMs = Number.isFinite(opts.nowMs) ? Number(opts.nowMs) : Date.now();
  const retentionDays = clampRetentionDays(opts.logRetentionDays);
  const isPidAlive = opts.isPidAlive ?? defaultPidAlive;
  const staleLocks = inspectLocks(lockDir, isPidAlive);
  const deadLockBytes = staleLocks.reduce((sum, lock) => sum + (lock.pid != null && !lock.alive ? fileSize(lock.path) : 0), 0);
  const versionEntries = versionEntryPaths(versionsDir);
  const targetPaths = new Set([
    dbPath,
    `${dbPath}-wal`,
    `${dbPath}-shm`,
    logDir,
    summaryDir,
    versionsDir,
    lockDir,
    memoryDir,
    parentSummaryDir,
    ...versionEntries.map((entry) => entry.path),
  ]);
  const tree = walkAuditTree(rootDir, targetPaths, logDir);
  const footprintFor = (path: string) => tree.footprints.get(path) ?? { bytes: 0, files: 0 };
  const oldLogs = classifyOldLogFiles(tree.logFiles, retentionDays, nowMs);
  const sqlite = inspectSqlite(dbPath, new Set(staleLocks.map((lock) => lock.sessionId)));
  const reclaimableBytes = deadLockBytes + oldLogs.bytes;
  const buckets = [
    bucket('sessions.db', dbPath, 0, 'primary local session database; freelist is reported separately and is never auto-deleted', footprintFor(dbPath)),
    bucket('sessions.db-wal', `${dbPath}-wal`, 0, 'SQLite write-ahead log; never manually delete while using Devin', footprintFor(`${dbPath}-wal`)),
    bucket('sessions.db-shm', `${dbPath}-shm`, 0, 'SQLite shared-memory sidecar; never manually delete while using Devin', footprintFor(`${dbPath}-shm`)),
    bucket('logs', logDir, oldLogs.bytes, `regular log files older than ${retentionDays} days are safe cleanup candidates`, footprintFor(logDir)),
    bucket('summaries', summaryDir, 0, 'session summaries are user history and never auto-deleted', footprintFor(summaryDir)),
    bucket('_versions', versionsDir, 0, 'versioned payloads are read-only advisor data and never auto-deleted', footprintFor(versionsDir)),
    bucket('session_locks', lockDir, deadLockBytes, 'only locks whose numeric PID is dead are safe cleanup candidates', footprintFor(lockDir)),
    bucket('memory', memoryDir, 0, 'Devin memory vault; inspect manually, never auto-deleted', footprintFor(memoryDir)),
    bucket('parent_summaries', parentSummaryDir, 0, 'parent summary vault; inspect manually, never auto-deleted', footprintFor(parentSummaryDir)),
  ];
  return {
    rootDir,
    totalBytes: tree.total.bytes,
    reclaimableBytes,
    sqlite: {
      dbBytes: sqlite.dbBytes,
      walBytes: sqlite.walBytes,
      shmBytes: sqlite.shmBytes,
      pageSize: sqlite.pageSize,
      pageCount: sqlite.pageCount,
      freelistCount: sqlite.freelistCount,
      freelistBytes: sqlite.freelistBytes,
    },
    buckets,
    staleLocks,
    oldLogFiles: { count: oldLogs.count, bytes: oldLogs.bytes, olderThanDays: oldLogs.olderThanDays },
    topSessions: sqlite.topSessions,
    versions: inspectVersions(versionsDir, tree.footprints),
    generatedAt: new Date(nowMs).toISOString(),
  };
}

function removeIfRegularFile(path: string, dryRun: boolean) {
  const stat = lstatSafe(path);
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) return null;
  if (!dryRun) {
    try {
      unlinkSync(path);
    } catch (error) {
      if ((error as any)?.code === 'ENOENT') return null;
      throw error;
    }
  }
  return stat.size;
}

export function cleanSafeArtifacts(opts: {
  shareDir?: string;
  cleanDeadLocks?: boolean;
  cleanOldLogs?: boolean;
  logRetentionDays?: number;
  dryRun?: boolean;
  isPidAlive?: (pid: number) => boolean;
  nowMs?: number;
} = {}): CleanupResult {
  const rootDir = opts.shareDir ?? devinShareRoot();
  const cliDir = join(rootDir, 'cli');
  const dryRun = opts.dryRun !== false;
  const retentionDays = clampRetentionDays(opts.logRetentionDays);
  const nowMs = Number.isFinite(opts.nowMs) ? Number(opts.nowMs) : Date.now();
  const isPidAlive = opts.isPidAlive ?? defaultPidAlive;
  const result: CleanupResult = { dryRun, removedLocks: [], removedLogs: [], reclaimedBytes: 0, skippedActiveLocks: [] };
  if (opts.cleanDeadLocks !== false) {
    for (const lock of inspectLocks(join(cliDir, 'session_locks'), isPidAlive)) {
      if (lock.pid != null && lock.alive) {
        result.skippedActiveLocks.push(`${lock.sessionId}.lock`);
        continue;
      }
      if (lock.pid == null) continue;
      const bytes = removeIfRegularFile(lock.path, dryRun);
      if (bytes != null) {
        result.removedLocks.push(lock.path);
        result.reclaimedBytes += bytes;
      }
    }
  }
  if (opts.cleanOldLogs !== false) {
    for (const file of oldLogFiles(join(cliDir, 'logs'), retentionDays, nowMs).files) {
      const bytes = removeIfRegularFile(file.path, dryRun);
      if (bytes != null) {
        result.removedLogs.push(file.path);
        result.reclaimedBytes += bytes;
      }
    }
  }
  return result;
}

function vaultDir(rootDir: string, source: 'memory' | 'parent_summary') {
  return join(rootDir, source === 'memory' ? 'memory' : 'parent_summaries');
}

function cleanPreview(text: string) {
  return text.replace(/\s+/g, ' ').trim().slice(0, 240);
}

function vaultEntry(rootDir: string, source: 'memory' | 'parent_summary', name: string): MemoryVaultEntry | null {
  const path = join(vaultDir(rootDir, source), name);
  const stat = lstatSafe(path);
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) return null;
  let preview = '';
  try {
    preview = cleanPreview(readFileSync(path, 'utf8').slice(0, 1200));
  } catch {
  }
  return {
    id: `${source}:${name}`,
    source,
    name,
    path,
    bytes: stat.size,
    updatedAt: new Date(stat.mtimeMs).toISOString(),
    preview,
  };
}

export function listMemoryVault(opts: { shareDir?: string } = {}): MemoryVaultEntry[] {
  const rootDir = opts.shareDir ?? devinShareRoot();
  const entries: MemoryVaultEntry[] = [];
  for (const source of ['memory', 'parent_summary'] as const) {
    let names: string[] = [];
    try {
      names = readdirSync(vaultDir(rootDir, source));
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith('.md')) continue;
      const entry = vaultEntry(rootDir, source, name);
      if (entry) entries.push(entry);
    }
  }
  return entries.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

const VAULT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.md$/;

export function readMemoryVaultFile(
  source: 'memory' | 'parent_summary',
  name: string,
  opts: { shareDir?: string; maxChars?: number } = {},
): { entry: MemoryVaultEntry; content: string } | null {
  if ((source !== 'memory' && source !== 'parent_summary') || !VAULT_NAME_PATTERN.test(String(name ?? ''))) return null;
  const rootDir = opts.shareDir ?? devinShareRoot();
  const entry = vaultEntry(rootDir, source, name);
  if (!entry) return null;
  try {
    const limit = Number.isFinite(opts.maxChars) ? Math.max(1, Math.min(500_000, Math.floor(Number(opts.maxChars)))) : 100_000;
    const content = readFileSync(entry.path, 'utf8').slice(0, limit);
    return { entry, content };
  } catch {
    return null;
  }
}


export interface PlanVaultEntry {
  name: string;
  bytes: number;
  modifiedAt: string;
  title: string | null;
  preview: string;
}

export function devinPlansRoot(homeDir = homedir()): string {
  return join(homeDir, '.devin', 'plans');
}

function plansDirFromOpts(opts: { plansDir?: string } = {}) {
  return opts.plansDir ?? devinPlansRoot();
}

function safePlanText(text: string) {
  return redactHookSecrets(text);
}

type PlanVaultEntryWithStat = PlanVaultEntry & { mtimeMs: number };

function planVaultEntry(plansDir: string, name: string): PlanVaultEntryWithStat | null {
  const path = join(plansDir, name);
  const stat = lstatSafe(path);
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) return null;
  let text = '';
  try {
    text = readFileSync(path, 'utf8').slice(0, 12_000);
  } catch {
  }
  const heading = text.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? '';
  const safe = safePlanText(text);
  return {
    name,
    bytes: stat.size,
    modifiedAt: new Date(stat.mtimeMs).toISOString(),
    mtimeMs: stat.mtimeMs,
    title: heading ? safePlanText(heading).slice(0, 160) : null,
    preview: safe.slice(0, 240),
  };
}

export function listPlanVault(opts: { plansDir?: string } = {}): PlanVaultEntry[] {
  const plansDir = plansDirFromOpts(opts);
  let names: string[] = [];
  try {
    names = readdirSync(plansDir);
  } catch {
    return [];
  }
  const entries: PlanVaultEntryWithStat[] = [];
  for (const name of names) {
    if (!name.endsWith('.md')) continue;
    const entry = planVaultEntry(plansDir, name);
    if (entry) entries.push(entry);
  }
  return entries
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .map(({ mtimeMs: _mtimeMs, ...entry }) => entry);
}

const PLAN_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.md$/;

function validPlanName(name: unknown): name is string {
  const value = String(name ?? '');
  return PLAN_NAME_PATTERN.test(value) && !value.includes('..') && !value.includes('/') && !value.includes('\\');
}

export function readPlanVaultFile(
  name: string,
  opts: { plansDir?: string; maxChars?: number } = {},
): { name: string; bytes: number; modifiedAt: string; content: string; truncated: boolean } | null {
  if (!validPlanName(name)) return null;
  const plansDir = plansDirFromOpts(opts);
  const path = join(plansDir, name);
  const stat = lstatSafe(path);
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) return null;
  try {
    const limit = Number.isFinite(opts.maxChars) ? Math.max(1, Math.min(500_000, Math.floor(Number(opts.maxChars)))) : 100_000;
    const raw = readFileSync(path, 'utf8');
    return {
      name,
      bytes: stat.size,
      modifiedAt: new Date(stat.mtimeMs).toISOString(),
      content: raw.slice(0, limit),
      truncated: raw.length > limit,
    };
  } catch {
    return null;
  }
}

export function findSessionPlans(sessionId: string, opts: { dbPath?: string; plansDir?: string } = {}): PlanVaultEntry[] {
  const plansDir = plansDirFromOpts(opts);
  const entries = listPlanVault({ plansDir });
  if (!entries.length) return [];
  let rows: Array<{ chat_message?: unknown }> = [];
  try {
    const db = new DatabaseSync(opts.dbPath ?? join(devinShareRoot(), 'cli', 'sessions.db'), { readOnly: true });
    try {
      rows = db.prepare(
        `SELECT chat_message
         FROM message_nodes
         WHERE session_id = ?
           AND instr(chat_message, '.devin/plans/') > 0
         ORDER BY node_id DESC
         LIMIT 20`,
      ).all(sessionId) as Array<{ chat_message?: unknown }>;
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
  const referenced = new Set<string>();
  const referencePattern = /\.devin\/plans\/([A-Za-z0-9._-]+\.md)/g;
  for (const row of rows) {
    const text = String(row.chat_message ?? '');
    for (const match of text.matchAll(referencePattern)) {
      const name = match[1];
      if (validPlanName(name)) referenced.add(name);
    }
  }
  return entries.filter((entry) => referenced.has(entry.name));
}
