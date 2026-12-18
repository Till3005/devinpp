import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readdirSync, readlinkSync, readSync, statSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { devinShareRoot } from './hygiene.ts';
import { getCachedProcessSnapshot, type ProcessEntry } from './process-table.ts';
import { redactHookSecrets } from './live-hooks.ts';

export interface DevinProcessEntry {
  pid: number;
  ppid: number;
  role: 'acp' | 'summarizer' | 'codemap' | 'renderer' | 'desktop_main' | 'helper' | 'cli';
  rssBytes: number;
  cpuPct: number;
  elapsed: string;
  command: string;
}

export interface ProcessHealthReport {
  totalRssBytes: number;
  acpRssBytes: number;
  rendererRssBytes: number;
  processes: DevinProcessEntry[];
  alerts: Array<{ severity: 'warn' | 'critical'; code: 'acp_memory_high' | 'renderer_memory_high' | 'cpu_spin'; pid: number; message: string }>;
  sampledAt: string;
}

function bytesText(bytes: number) {
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

function executableName(command: string) {
  const first = command.trim().split(/\s+/, 1)[0]?.replace(/^['"]|['"]$/g, '') ?? '';
  return first.split('/').pop() ?? '';
}

function isDevinProcessCommand(command: string) {
  if (!command || /\bdevinpp\b|devin\+\+/.test(command)) return false;
  const executableText = command.trim().replace(/^['"]/, '');
  if (executableText.startsWith('/Applications/Devin.app/')) return true;
  return executableName(command) === 'devin';
}

function classifyProcess(command: string): DevinProcessEntry['role'] {
  if (/\bdevin\s+acp\b/.test(command) && /--agent-type[=\s]+summarizer\b/.test(command)) return 'summarizer';
  if (/\bdevin\s+acp\b/.test(command) && /--agent-type[=\s]+codemap\b/.test(command)) return 'codemap';
  if (/\bdevin\s+acp\b/.test(command)) return 'acp';
  if (command.includes('--type=renderer')) return 'renderer';
  if (command.includes('/Applications/Devin.app/Contents/MacOS/Devin')) return 'desktop_main';
  if (command.includes('Devin Helper')) return 'helper';
  return 'cli';
}

function parsePsOutput(output: string): DevinProcessEntry[] {
  const out: DevinProcessEntry[] = [];
  for (const line of output.split('\n')) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+([0-9]+(?:\.[0-9]+)?)\s+(\S+)\s+(.+?)\s*$/);
    if (!match) continue;
    const command = match[6];
    if (!isDevinProcessCommand(command)) continue;
    out.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      role: classifyProcess(command),
      rssBytes: Number(match[3]) * 1024,
      cpuPct: Number(match[4]),
      elapsed: match[5],
      command: redactHookSecrets(command).slice(0, 1000),
    });
  }
  return out.sort((a, b) => b.rssBytes - a.rssBytes || a.pid - b.pid);
}

function isAcpFamily(role: DevinProcessEntry['role']) {
  return role === 'acp' || role === 'summarizer' || role === 'codemap';
}

export function auditDevinProcessesFromSnapshot(entries: Array<{ pid: number; ppid: number; rssBytes: number; cpuPct: number; command: string }>, opts: { acpWarnBytes?: number; acpCritBytes?: number; rendererWarnBytes?: number; cpuSpinPct?: number } = {}): ProcessHealthReport {
  const processes = entries
    .filter((entry) => isDevinProcessCommand(entry.command))
    .map((entry) => ({
      pid: entry.pid,
      ppid: entry.ppid,
      role: classifyProcess(entry.command),
      rssBytes: entry.rssBytes,
      cpuPct: entry.cpuPct,
      elapsed: '',
      command: redactHookSecrets(entry.command).slice(0, 1000),
    }))
    .sort((a, b) => b.rssBytes - a.rssBytes || a.pid - b.pid);
  return buildProcessReport(processes, opts);
}

function buildProcessReport(processes: DevinProcessEntry[], opts: { acpWarnBytes?: number; acpCritBytes?: number; rendererWarnBytes?: number; cpuSpinPct?: number }): ProcessHealthReport {
  const acpWarnBytes = opts.acpWarnBytes ?? 1024 ** 3;
  const acpCritBytes = opts.acpCritBytes ?? 2.5 * 1024 ** 3;
  const rendererWarnBytes = opts.rendererWarnBytes ?? 1.5 * 1024 ** 3;
  const cpuSpinPct = opts.cpuSpinPct ?? 85;
  const alerts: ProcessHealthReport['alerts'] = [];
  for (const process of processes) {
    if (isAcpFamily(process.role) && process.rssBytes >= acpWarnBytes) {
      const critical = process.rssBytes >= acpCritBytes;
      alerts.push({
        severity: critical ? 'critical' : 'warn',
        code: 'acp_memory_high',
        pid: process.pid,
        message: `${process.role} process ${process.pid} is using ${bytesText(process.rssBytes)} RSS`,
      });
    }
    if (process.role === 'renderer' && process.rssBytes >= rendererWarnBytes) {
      alerts.push({
        severity: 'warn',
        code: 'renderer_memory_high',
        pid: process.pid,
        message: `Devin renderer process ${process.pid} is using ${bytesText(process.rssBytes)} RSS`,
      });
    }
    if ((process.role === 'cli' || process.role === 'acp') && process.cpuPct >= cpuSpinPct) {
      alerts.push({
        severity: 'warn',
        code: 'cpu_spin',
        pid: process.pid,
        message: `${process.role} process ${process.pid} is spinning at ${process.cpuPct.toFixed(1)}% CPU`,
      });
    }
  }
  return {
    totalRssBytes: processes.reduce((sum, process) => sum + process.rssBytes, 0),
    acpRssBytes: processes.filter((process) => isAcpFamily(process.role)).reduce((sum, process) => sum + process.rssBytes, 0),
    rendererRssBytes: processes.filter((process) => process.role === 'renderer').reduce((sum, process) => sum + process.rssBytes, 0),
    processes,
    alerts,
    sampledAt: new Date().toISOString(),
  };
}

export function auditDevinProcesses(opts: { psOutput?: string; acpWarnBytes?: number; acpCritBytes?: number; rendererWarnBytes?: number; cpuSpinPct?: number } = {}): ProcessHealthReport {
  let output = opts.psOutput;
  if (output == null) {
    const result = spawnSync('ps', ['-eo', 'pid=,ppid=,rss=,%cpu=,etime=,command='], { encoding: 'utf8', timeout: 3000 });
    output = typeof result.stdout === 'string' ? result.stdout : '';
  }
  return buildProcessReport(parsePsOutput(output), opts);
}

let processCache: { key: string; atMs: number; report: ProcessHealthReport } | null = null;

function copyProcessReport(report: ProcessHealthReport): ProcessHealthReport {
  return JSON.parse(JSON.stringify(report)) as ProcessHealthReport;
}

export function auditDevinProcessesCached(opts: { psOutput?: string; acpWarnBytes?: number; acpCritBytes?: number; rendererWarnBytes?: number; cpuSpinPct?: number } = {}): ProcessHealthReport {
  if (opts.psOutput != null) return auditDevinProcesses(opts);
  const key = JSON.stringify({
    acpWarnBytes: opts.acpWarnBytes ?? null,
    acpCritBytes: opts.acpCritBytes ?? null,
    rendererWarnBytes: opts.rendererWarnBytes ?? null,
    cpuSpinPct: opts.cpuSpinPct ?? null,
  });
  const nowMs = Date.now();
  if (processCache && processCache.key === key && nowMs - processCache.atMs < 8000) return copyProcessReport(processCache.report);
  const shared = getCachedProcessSnapshot();
  const report = shared && nowMs - shared.at < 8000
    ? auditDevinProcessesFromSnapshot(shared.entries as ProcessEntry[], opts)
    : auditDevinProcesses(opts);
  processCache = { key, atMs: nowMs, report: copyProcessReport(report) };
  return report;
}

export interface SkillProviderHealth {
  provider: string;
  dir: string;
  exists: boolean;
  totalEntries: number;
  validSkills: number;
  brokenSymlinks: Array<{ name: string; path: string; target: string | null }>;
  missingSkillMd: string[];
  badFrontmatter: string[];
}

export interface SkillsHealthReport {
  providers: SkillProviderHealth[];
  totalValid: number;
  totalBrokenSymlinks: number;
  totalMissingSkillMd: number;
  totalBadFrontmatter: number;
  duplicateNames: Array<{ name: string; providers: string[] }>;
  generatedAt: string;
}

export interface SkillCleanupResult {
  dryRun: boolean;
  removed: string[];
  skipped: string[];
}

const DEFAULT_SKILL_PROVIDERS: Array<{ provider: string; relativeDir: string }> = [
  { provider: 'devin', relativeDir: '.config/devin/skills' },
  { provider: 'agents', relativeDir: '.agents/skills' },
  { provider: 'claude', relativeDir: '.claude/skills' },
  { provider: 'codex', relativeDir: '.codex/skills' },
  { provider: 'cursor', relativeDir: '.cursor/skills' },
  { provider: 'windsurf', relativeDir: '.codeium/windsurf/skills' },
];

function providerDirs(homeDir: string, providers?: string[]) {
  const wanted = providers && providers.length ? new Set(providers) : null;
  return DEFAULT_SKILL_PROVIDERS
    .filter((entry) => !wanted || wanted.has(entry.provider))
    .map((entry) => ({ provider: entry.provider, dir: join(homeDir, entry.relativeDir) }));
}

function readLinkSafe(path: string) {
  try {
    return readlinkSync(path);
  } catch {
    return null;
  }
}

function readHead(path: string, maxBytes: number) {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const length = Math.max(0, Math.min(fstatSync(fd).size, maxBytes));
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, 0);
    return buffer.toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd != null) {
      try { closeSync(fd); } catch {
      }
    }
  }
}

export function auditDevinSkills(opts: { homeDir?: string; providers?: string[] } = {}): SkillsHealthReport {
  const homeDir = opts.homeDir ?? homedir();
  const names = new Map<string, Set<string>>();
  const providers = providerDirs(homeDir, opts.providers).map(({ provider, dir }) => {
    const health: SkillProviderHealth = {
      provider,
      dir,
      exists: false,
      totalEntries: 0,
      validSkills: 0,
      brokenSymlinks: [],
      missingSkillMd: [],
      badFrontmatter: [],
    };
    let entries: string[] = [];
    try {
      entries = readdirSync(dir).filter((name) => !name.startsWith('.')).sort();
      health.exists = true;
    } catch {
      return health;
    }
    health.totalEntries = entries.length;
    for (const name of entries) {
      const path = join(dir, name);
      let stat;
      try {
        stat = lstatSync(path);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) {
        let resolved = null as ReturnType<typeof statSync> | null;
        try {
          resolved = statSync(path);
        } catch (error) {
          const code = (error as any)?.code;
          if (code === 'ENOENT' || code === 'ELOOP') health.brokenSymlinks.push({ name, path, target: readLinkSafe(path) });
          continue;
        }
        stat = resolved;
      }
      if (!stat.isDirectory()) continue;
      const skillPath = join(path, 'SKILL.md');
      if (!existsSync(skillPath)) {
        health.missingSkillMd.push(name);
        continue;
      }
      let head = '';
      try {
        head = readHead(skillPath, 1024);
      } catch {
        health.missingSkillMd.push(name);
        continue;
      }
      if (!head.startsWith('---')) {
        health.badFrontmatter.push(name);
        continue;
      }
      health.validSkills += 1;
      const bucket = names.get(name) ?? new Set<string>();
      bucket.add(provider);
      names.set(name, bucket);
    }
    return health;
  });
  return {
    providers,
    totalValid: providers.reduce((sum, provider) => sum + provider.validSkills, 0),
    totalBrokenSymlinks: providers.reduce((sum, provider) => sum + provider.brokenSymlinks.length, 0),
    totalMissingSkillMd: providers.reduce((sum, provider) => sum + provider.missingSkillMd.length, 0),
    totalBadFrontmatter: providers.reduce((sum, provider) => sum + provider.badFrontmatter.length, 0),
    duplicateNames: [...names.entries()]
      .filter(([, owners]) => owners.size > 1)
      .map(([name, owners]) => ({ name, providers: [...owners].sort() }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    generatedAt: new Date().toISOString(),
  };
}

export function cleanBrokenSkillSymlinks(opts: { homeDir?: string; providers?: string[]; dryRun?: boolean } = {}): SkillCleanupResult {
  const dryRun = opts.dryRun !== false;
  const report = auditDevinSkills({ homeDir: opts.homeDir, providers: opts.providers });
  const removed: string[] = [];
  const skipped: string[] = [];
  for (const provider of report.providers) {
    for (const broken of provider.brokenSymlinks) {
      try {
        const stat = lstatSync(broken.path);
        if (!stat.isSymbolicLink() || existsSync(broken.path)) {
          skipped.push(broken.path);
          continue;
        }
        if (!dryRun) unlinkSync(broken.path);
        removed.push(broken.path);
      } catch {
        skipped.push(broken.path);
      }
    }
  }
  return { dryRun, removed, skipped };
}

export interface LogForensicsReport {
  logDir: string;
  filesScanned: number;
  emptyCompactions: number;
  prefixDuplications: number;
  maxMessagesCopied: number;
  rateLimitAborts: number;
  skillsLoadErrorEvents: number;
  maxSkillsLoadErrors: number;
  disconnectRetries: number;
  toolJsonErrors: number;
  droppedTodos: number;
  recentIncidents: Array<{ at: string; kind: string; detail: string }>;
  generatedAt: string;
}

function boundedIncidentDetail(line: string) {
  return redactHookSecrets(line.replace(/\s+/g, ' ').trim()).slice(0, 360);
}

function incidentAt(line: string, fallback: string) {
  const first = line.trim().split(/\s+/, 1)[0] ?? '';
  return /^\d{4}-\d{2}-\d{2}T/.test(first) ? first : fallback;
}

function readTail(path: string, maxBytes: number) {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    const length = Math.max(0, Math.min(size, maxBytes));
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, Math.max(0, size - length));
    const text = buffer.toString('utf8');
    if (size > length) {
      const firstNewline = text.indexOf('\n');
      return firstNewline >= 0 ? text.slice(firstNewline + 1) : '';
    }
    return text;
  } catch {
    return '';
  } finally {
    if (fd != null) {
      try { closeSync(fd); } catch {
      }
    }
  }
}

export function auditDevinLogs(opts: { logDir?: string; maxFiles?: number; maxBytesPerFile?: number } = {}): LogForensicsReport {
  const logDir = opts.logDir ?? join(devinShareRoot(), 'cli', 'logs');
  const maxFiles = Math.max(1, Math.min(100, Math.floor(opts.maxFiles ?? 15)));
  const maxBytesPerFile = Math.max(1, Math.min(16 * 1024 ** 2, Math.floor(opts.maxBytesPerFile ?? 2 * 1024 ** 2)));
  const report: LogForensicsReport = {
    logDir,
    filesScanned: 0,
    emptyCompactions: 0,
    prefixDuplications: 0,
    maxMessagesCopied: 0,
    rateLimitAborts: 0,
    skillsLoadErrorEvents: 0,
    maxSkillsLoadErrors: 0,
    disconnectRetries: 0,
    toolJsonErrors: 0,
    droppedTodos: 0,
    recentIncidents: [],
    generatedAt: new Date().toISOString(),
  };
  let names: string[] = [];
  try {
    names = readdirSync(logDir);
  } catch {
    return report;
  }
  const files = names.map((name) => {
    const path = join(logDir, name);
    try {
      const stat = lstatSync(path);
      return stat.isFile() && !stat.isSymbolicLink() ? { path, mtimeMs: stat.mtimeMs } : null;
    } catch {
      return null;
    }
  }).filter((file): file is { path: string; mtimeMs: number } => file != null)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, maxFiles);
  report.filesScanned = files.length;
  const incidents: LogForensicsReport['recentIncidents'] = [];
  const addIncident = (line: string, kind: string, fileMtimeMs: number) => {
    incidents.push({
      at: incidentAt(line, new Date(fileMtimeMs).toISOString()),
      kind,
      detail: boundedIncidentDetail(line),
    });
  };
  for (const file of files) {
    const text = readTail(file.path, maxBytesPerFile);
    for (const line of text.split('\n')) {
      if (!line) continue;
      if (line.includes('summary_shape="empty"')) {
        report.emptyCompactions += 1;
        addIncident(line, 'empty_compaction', file.mtimeMs);
      }
      if (line.includes('MessageChain tree duplication: system prefix changed')) {
        report.prefixDuplications += 1;
        const copied = Number(line.match(/messages_to_copy=(\d+)/)?.[1] ?? 0);
        report.maxMessagesCopied = Math.max(report.maxMessagesCopied, Number.isFinite(copied) ? copied : 0);
        addIncident(line, 'prefix_duplication', file.mtimeMs);
      }
      if (line.includes('Exhausted inference retries') || line.includes('Reached free model rate limit')) {
        report.rateLimitAborts += 1;
        addIncident(line, 'rate_limit_abort', file.mtimeMs);
      }
      const skills = line.match(/skills_loading:\s*skills discovery:.*errors=(\d+)/);
      if (skills && Number(skills[1]) > 0) {
        report.skillsLoadErrorEvents += 1;
        report.maxSkillsLoadErrors = Math.max(report.maxSkillsLoadErrors, Number(skills[1]));
        addIncident(line, 'skills_load_errors', file.mtimeMs);
      }
      if (/Backend stream creation failed|Inference\(Disconnected|HTTP 502/.test(line)) {
        report.disconnectRetries += 1;
        addIncident(line, 'disconnect_retry', file.mtimeMs);
      }
      if (line.includes('Tool validation failed for')) {
        report.toolJsonErrors += 1;
        addIncident(line, 'tool_json_error', file.mtimeMs);
      }
      const dropped = line.match(/Detected (\d+) dropped pending todo/);
      if (dropped) {
        report.droppedTodos += Number(dropped[1]) || 1;
        addIncident(line, 'dropped_todos', file.mtimeMs);
      }
    }
  }
  report.recentIncidents = incidents
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 25);
  return report;
}

export interface SecretExposureMatch {
  pattern: string;
  label: string;
  sessionCount: number;
  nodeCount: number;
  sessions: Array<{ sessionId: string; title: string | null; nodeCount: number }>;
}

export interface SecretAuditReport {
  dbPath: string;
  totalMatchedNodes: number;
  affectedSessions: number;
  matches: SecretExposureMatch[];
  generatedAt: string;
}

interface SecretPattern {
  pattern: string;
  label: string;
  needle: string;
  glob: string;
}

const SECRET_PATTERNS: SecretPattern[] = [
  { pattern: 'github_pat', label: 'GitHub classic personal access token', needle: 'ghp_', glob: '*ghp_[A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9]*' },
  { pattern: 'github_fine_pat', label: 'GitHub fine-grained personal access token', needle: 'github_pat_', glob: '*github_pat_[A-Za-z0-9_][A-Za-z0-9_][A-Za-z0-9_][A-Za-z0-9_][A-Za-z0-9_][A-Za-z0-9_][A-Za-z0-9_][A-Za-z0-9_]*' },
  { pattern: 'openai_key', label: 'OpenAI project API key', needle: 'sk-proj-', glob: '*sk-proj-[A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-]*' },
  { pattern: 'anthropic_key', label: 'Anthropic API key', needle: 'sk-ant-', glob: '*sk-ant-[A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-]*' },
  { pattern: 'aws_access_key', label: 'AWS access key id', needle: 'AKIA', glob: '*AKIA[0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z]*' },
  { pattern: 'slack_token', label: 'Slack token', needle: 'xox', glob: '*xox[baprs]-[A-Za-z0-9-][A-Za-z0-9-][A-Za-z0-9-][A-Za-z0-9-][A-Za-z0-9-][A-Za-z0-9-][A-Za-z0-9-][A-Za-z0-9-]*' },
  { pattern: 'private_key', label: 'PEM private key', needle: '-----BEGIN ', glob: '*-----BEGIN *PRIVATE KEY-----*' },
];

function fileStamp(path: string) {
  try {
    const stat = statSync(path);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return 'missing';
  }
}

function secretCacheKey(dbPath: string) {
  return `${dbPath}|${fileStamp(dbPath)}|${fileStamp(`${dbPath}-wal`)}`;
}

function copySecretReport(report: SecretAuditReport): SecretAuditReport {
  return JSON.parse(JSON.stringify(report)) as SecretAuditReport;
}

let secretsCache: { key: string; report: SecretAuditReport } | null = null;

function quoteSqlString(value: string) {
  return `'${value.replace(/'/g, "''")}'`;
}

function emptySecretReport(dbPath: string): SecretAuditReport {
  return { dbPath, totalMatchedNodes: 0, affectedSessions: 0, matches: [], generatedAt: new Date().toISOString() };
}

export function auditSessionSecrets(opts: { dbPath?: string } = {}): SecretAuditReport {
  const dbPath = opts.dbPath ?? join(devinShareRoot(), 'cli', 'sessions.db');
  if (!existsSync(dbPath)) return emptySecretReport(dbPath);
  const key = secretCacheKey(dbPath);
  if (secretsCache?.key === key) return copySecretReport(secretsCache.report);
  const report = emptySecretReport(dbPath);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const exactCases = SECRET_PATTERNS.map((pattern) => `(instr(chat_message, ${quoteSqlString(pattern.needle)}) > 0 AND chat_message GLOB ${quoteSqlString(pattern.glob)})`);
    const selectCases = SECRET_PATTERNS.map((pattern, index) => `SUM(CASE WHEN instr(chat_message, ${quoteSqlString(pattern.needle)}) > 0 AND chat_message GLOB ${quoteSqlString(pattern.glob)} THEN 1 ELSE 0 END) AS p${index}`).join(',\n       ');
    const whereCases = SECRET_PATTERNS.map((pattern) => `instr(chat_message, ${quoteSqlString(pattern.needle)}) > 0`).join(' OR ');
    const rows = db.prepare(
      `SELECT session_id,\n       SUM(CASE WHEN ${exactCases.join(' OR ')} THEN 1 ELSE 0 END) AS matched_nodes,\n       ${selectCases}\n       FROM message_nodes\n       WHERE ${whereCases}\n       GROUP BY session_id`
    ).all() as Array<Record<string, unknown>>;
    const affected = new Set<string>();
    const matches: SecretExposureMatch[] = [];
    SECRET_PATTERNS.forEach((pattern, index) => {
      const sessions = rows
        .map((row) => ({ sessionId: String(row.session_id ?? ''), nodeCount: Number(row[`p${index}`] ?? 0) }))
        .filter((row) => row.sessionId && row.nodeCount > 0)
        .sort((a, b) => b.nodeCount - a.nodeCount || a.sessionId.localeCompare(b.sessionId));
      if (!sessions.length) return;
      for (const row of sessions) affected.add(row.sessionId);
      matches.push({
        pattern: pattern.pattern,
        label: pattern.label,
        sessionCount: sessions.length,
        nodeCount: sessions.reduce((sum, row) => sum + row.nodeCount, 0),
        sessions: sessions.map((row) => ({ sessionId: row.sessionId, title: null, nodeCount: row.nodeCount })),
      });
    });
    const sessionIds = [...affected];
    if (sessionIds.length) {
      try {
        const placeholders = sessionIds.map(() => '?').join(',');
        const titles = db.prepare(`SELECT id, title FROM sessions WHERE id IN (${placeholders})`).all(...sessionIds) as Array<Record<string, unknown>>;
        const titleById = new Map(titles.map((row) => [String(row.id ?? ''), typeof row.title === 'string' ? row.title : null]));
        for (const match of matches) {
          for (const session of match.sessions) {
            const title = titleById.get(session.sessionId) ?? null;
            session.title = typeof title === 'string' ? redactHookSecrets(title) : null;
          }
        }
      } catch {
      }
    }
    report.matches = matches;
    report.totalMatchedNodes = rows.reduce((sum, row) => sum + Number(row.matched_nodes ?? 0), 0);
    report.affectedSessions = affected.size;
  } finally {
    db.close();
  }
  secretsCache = { key, report: copySecretReport(report) };
  return report;
}

export function auditDesktopHealth(opts: { homeDir?: string; shareDir?: string; dbPath?: string; includeSecrets?: boolean; psOutput?: string } = {}): { processes: ProcessHealthReport; skills: SkillsHealthReport; logs: LogForensicsReport; secrets: SecretAuditReport | null; generatedAt: string } {
  const shareDir = opts.shareDir ?? devinShareRoot();
  return {
    processes: auditDevinProcessesCached({ psOutput: opts.psOutput }),
    skills: auditDevinSkills({ homeDir: opts.homeDir }),
    logs: auditDevinLogs({ logDir: join(shareDir, 'cli', 'logs') }),
    secrets: opts.includeSecrets === true ? auditSessionSecrets({ dbPath: opts.dbPath ?? join(shareDir, 'cli', 'sessions.db') }) : null,
    generatedAt: new Date().toISOString(),
  };
}
