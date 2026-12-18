import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { devinppDataDir } from './state-paths.ts';
import { dirname, join } from 'node:path';
import { recordHookPayload, redactHookSecrets, type LiveHookStatus } from './live-hooks.ts';
import { findMatchingFinishGate, loadPedPolicy, type DoomLoopMode, type FinishGateRule, type PedPolicy, type SafetyShieldMode } from './ped-policy.ts';

export interface ToolTraceEntry {
  at: string;
  toolName: string | null;
  target: string | null;
  ok: boolean;
  errorHash: string | null;
  filePath: string | null;
}

export interface CheckResultEntry {
  at: string;
  command: string;
  ok: boolean;
  status: number;
  outputTail: string | null;
}

export interface GitSnapshot {
  capturedAt: string;
  branch: string | null;
  head: string | null;
  dirtyFiles: string[];
  dirtyCount: number;
  diffStat: string | null;
}

export interface SessionCapsule {
  sessionId: string;
  createdAt: string;
  updatedAt: string;
  projectDir: string | null;
  mission: string | null;
  pinnedMission: boolean;
  decisions: string[];
  doNotTouch: string[];
  touchedFiles: string[];
  recentTools: ToolTraceEntry[];
  recentChecks: CheckResultEntry[];
  recentOutputHashes?: string[];
  git: GitSnapshot | null;
  contextPct: number | null;
  lastVerifiedAt: string | null;
  lastVerifyOk: boolean | null;
  lastVerifyCommand: string | null;
  editedSinceVerify: boolean;
  stopGate: {
    loops: number;
    lastErrorHash: string | null;
    command: string | null;
    status: string | null;
    updatedAt: string | null;
  };
  doomLoop: { active: boolean; kind: string | null; detail: string | null } | null;
  shieldBlocks: number;
  compactionCount: number;
}

export interface ShieldVerdict {
  action: 'allow' | 'warn' | 'block';
  ruleId: string | null;
  reason: string | null;
}

export interface DoomLoopVerdict {
  triggered: boolean;
  kind: 'repeat_failure' | 'edit_churn' | 'failure_streak' | 'verbatim_repeat' | null;
  detail: string | null;
  count: number;
}

export interface FinishGateEvaluation {
  decision: 'allow' | 'block';
  status: 'skipped' | 'passed' | 'blocked' | 'circuit_broken';
  reason: string;
  nextLoops: number;
  errorHash: string | null;
  outputTail?: string;
}

export interface ShieldAuditEntry {
  at: string;
  sessionId: string;
  toolName: string | null;
  action: 'warn' | 'block';
  ruleId: string;
  reason: string;
  target: string | null;
  projectDir: string | null;
}

export interface HookProcessResult {
  status: LiveHookStatus | null;
  capsule: SessionCapsule | null;
  output: Record<string, unknown> | null;
  shield: ShieldVerdict | null;
  doomLoop: DoomLoopVerdict | null;
  finishGate: FinishGateEvaluation | null;
}

const sessionIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const sensitiveWritePattern = /(?:^|\/)(?:\.npmrc|id_rsa|id_ed25519)$|(?:^|\/|\b)credentials\.toml(?:$|\b)|(?:^|\/)\.ssh(?:\/|$)|(?:^|\/)\.aws\/credentials(?:$|\/)|(?:^|\/)\.gnupg(?:\/|$)/i;

export function capsulesDir(): string {
  return process.env.DEVINPP_CAPSULES_DIR ?? join(devinppDataDir(), 'capsules');
}

export function shieldAuditPath(): string {
  return process.env.DEVINPP_SHIELD_AUDIT_PATH ?? join(devinppDataDir(), 'shield-audit.jsonl');
}

function nowIso() {
  return new Date().toISOString();
}

function validSessionId(sessionId: string): boolean {
  return sessionIdPattern.test(sessionId);
}

function emptyCapsule(sessionId: string): SessionCapsule {
  const at = nowIso();
  return {
    sessionId,
    createdAt: at,
    updatedAt: at,
    projectDir: null,
    mission: null,
    pinnedMission: false,
    decisions: [],
    doNotTouch: [],
    touchedFiles: [],
    recentTools: [],
    recentChecks: [],
    git: null,
    contextPct: null,
    lastVerifiedAt: null,
    lastVerifyOk: null,
    lastVerifyCommand: null,
    editedSinceVerify: false,
    stopGate: { loops: 0, lastErrorHash: null, command: null, status: null, updatedAt: null },
    doomLoop: null,
    shieldBlocks: 0,
    compactionCount: 0,
  };
}

function cleanBoundedString(value: unknown, maxChars: number): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, maxChars) : null;
}

function boundedList(value: unknown, maxEntries: number, maxChars: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    const clean = cleanBoundedString(entry, maxChars);
    if (clean && !out.includes(clean)) out.push(clean);
    if (out.length >= maxEntries) break;
  }
  return out;
}

function boundedString(value: unknown, maxChars: number): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.trim();
  return clean ? clean.slice(0, maxChars) : null;
}

function boundedNumber(value: unknown, min: number, max: number): number | null {
  if (value == null) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, n));
}

function boundedCounter(value: unknown, max = 1_000_000): number {
  return Math.max(0, Math.min(max, Math.floor(Number(value) || 0)));
}

function sanitizeToolTraceEntry(value: unknown): ToolTraceEntry | null {
  if (!value || typeof value !== 'object') return null;
  const entry = value as Record<string, unknown>;
  return {
    at: boundedString(entry.at, 80) ?? new Date(0).toISOString(),
    toolName: boundedString(entry.toolName, 100),
    target: boundedString(entry.target, 500),
    ok: entry.ok !== false,
    errorHash: boundedString(entry.errorHash, 128),
    filePath: boundedString(entry.filePath, 500),
  };
}

function sanitizeCheckResultEntry(value: unknown): CheckResultEntry | null {
  if (!value || typeof value !== 'object') return null;
  const entry = value as Record<string, unknown>;
  return {
    at: boundedString(entry.at, 80) ?? new Date(0).toISOString(),
    command: boundedString(entry.command, 500) ?? '',
    ok: entry.ok === true,
    status: boundedCounter(entry.status, 1_000_000),
    outputTail: boundedString(entry.outputTail, 1200),
  };
}

function boundedEntries<T>(value: unknown, maxEntries: number, sanitize: (entry: unknown) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  const out: T[] = [];
  for (const entry of value.slice(-maxEntries)) {
    const clean = sanitize(entry);
    if (clean) out.push(clean);
  }
  return out.slice(-maxEntries);
}

function boundedJsonValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.slice(0, 500);
  if (typeof value === 'number') return Number.isFinite(value) ? Math.max(-1_000_000_000, Math.min(1_000_000_000, value)) : 0;
  if (typeof value === 'boolean' || value == null) return value;
  if (depth >= 2) return null;
  if (Array.isArray(value)) return value.slice(0, 20).map((entry) => boundedJsonValue(entry, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, 20)) out[key.slice(0, 80)] = boundedJsonValue(entry, depth + 1);
    return out;
  }
  return null;
}

function boundedUnknownList(value: unknown, maxEntries: number): unknown[] {
  return Array.isArray(value) ? value.slice(-maxEntries).map((entry) => boundedJsonValue(entry)) : [];
}

function boundedHashList(value: unknown, maxEntries = 8): string[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-maxEntries)
    .map((entry) => typeof entry === 'string' ? entry.trim().slice(0, 32) : '')
    .filter((entry) => /^[a-f0-9]{12,32}$/.test(entry));
}

function sanitizeGitSnapshot(value: unknown): GitSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  return {
    capturedAt: boundedString(raw.capturedAt, 80) ?? new Date(0).toISOString(),
    branch: boundedString(raw.branch, 160),
    head: boundedString(raw.head, 80),
    dirtyFiles: boundedList(raw.dirtyFiles, 25, 400),
    dirtyCount: boundedCounter(raw.dirtyCount, 100_000),
    diffStat: boundedString(raw.diffStat, 400),
  };
}

function sanitizeCapsule(raw: any): SessionCapsule | null {
  const sessionId = typeof raw?.sessionId === 'string' ? raw.sessionId : null;
  if (!sessionId || !validSessionId(sessionId)) return null;
  const base = emptyCapsule(sessionId);
  return {
    ...base,
    sessionId,
    createdAt: boundedString(raw?.createdAt, 80) ?? base.createdAt,
    updatedAt: boundedString(raw?.updatedAt, 80) ?? base.updatedAt,
    projectDir: boundedString(raw?.projectDir, 500),
    mission: boundedString(raw?.mission, 1200),
    pinnedMission: raw?.pinnedMission === true,
    decisions: boundedList(raw?.decisions, 20, 240),
    doNotTouch: boundedList(raw?.doNotTouch, 20, 240),
    touchedFiles: boundedList(raw?.touchedFiles, 40, 400),
    recentTools: boundedEntries(raw?.recentTools, 15, sanitizeToolTraceEntry),
    recentChecks: boundedEntries(raw?.recentChecks, 10, sanitizeCheckResultEntry),
    ...(Array.isArray(raw?.recentOutputHashes) ? { recentOutputHashes: boundedHashList(raw.recentOutputHashes, 8) } : {}),
    git: sanitizeGitSnapshot(raw?.git),
    contextPct: boundedNumber(raw?.contextPct, 0, 1000),
    lastVerifiedAt: boundedString(raw?.lastVerifiedAt, 80),
    lastVerifyOk: typeof raw?.lastVerifyOk === 'boolean' ? raw.lastVerifyOk : null,
    lastVerifyCommand: boundedString(raw?.lastVerifyCommand, 500),
    editedSinceVerify: raw?.editedSinceVerify === true,
    stopGate: {
      loops: Math.max(0, Math.min(100, Number(raw?.stopGate?.loops) || 0)),
      lastErrorHash: boundedString(raw?.stopGate?.lastErrorHash, 128),
      command: boundedString(raw?.stopGate?.command, 500),
      status: boundedString(raw?.stopGate?.status, 100),
      updatedAt: boundedString(raw?.stopGate?.updatedAt, 80),
    },
    doomLoop: raw?.doomLoop && typeof raw.doomLoop === 'object'
      ? { active: raw.doomLoop.active === true, kind: boundedString(raw.doomLoop.kind, 100), detail: boundedString(raw.doomLoop.detail, 500) }
      : null,
    shieldBlocks: boundedCounter(raw?.shieldBlocks),
    compactionCount: boundedCounter(raw?.compactionCount),
    ...(Array.isArray(raw?.recentFailures) ? { recentFailures: boundedUnknownList(raw.recentFailures, 12) } : {}),
    ...(Array.isArray(raw?.recentEdits) ? { recentEdits: boundedUnknownList(raw.recentEdits, 16) } : {}),
  };
}

function capsulePath(sessionId: string, dir = capsulesDir()) {
  return join(dir, `${sessionId}.json`);
}

export function readCapsule(sessionId: string, dir = capsulesDir()): SessionCapsule | null {
  if (!validSessionId(sessionId)) return null;
  try {
    return sanitizeCapsule(JSON.parse(readFileSync(capsulePath(sessionId, dir), 'utf8')));
  } catch {
    return null;
  }
}

export function writeCapsule(capsule: SessionCapsule, dir = capsulesDir()): SessionCapsule {
  if (!validSessionId(capsule.sessionId)) throw new Error('invalid session id');
  const clean = sanitizeCapsule({ ...capsule, updatedAt: nowIso() });
  if (!clean) throw new Error('invalid capsule');
  mkdirSync(dir, { recursive: true });
  const path = capsulePath(capsule.sessionId, dir);
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(clean, null, 2) + '\n');
  renameSync(tmp, path);
  return clean;
}

export function listCapsules(dir = capsulesDir(), limit = 50): SessionCapsule[] {
  if (!existsSync(dir)) return [];
  const out: SessionCapsule[] = [];
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.json'))) {
    const capsule = readCapsule(file.slice(0, -5), dir);
    if (capsule) out.push(capsule);
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, Math.max(1, limit));
}

export function updateCapsuleMission(sessionId: string, patch: { mission?: string | null; decisions?: string[]; doNotTouch?: string[]; projectDir?: string | null }, dir = capsulesDir()): SessionCapsule {
  const capsule = readCapsule(sessionId, dir) ?? emptyCapsule(sessionId);
  if (Object.hasOwn(patch, 'mission')) {
    capsule.mission = cleanBoundedString(patch.mission, 1200);
    capsule.pinnedMission = Boolean(capsule.mission);
  }
  if (patch.decisions) capsule.decisions = boundedList(patch.decisions, 20, 240);
  if (patch.doNotTouch) capsule.doNotTouch = boundedList(patch.doNotTouch, 20, 240);
  if (Object.hasOwn(patch, 'projectDir')) capsule.projectDir = cleanBoundedString(patch.projectDir, 500);
  return writeCapsule(capsule, dir);
}

export function appendShieldAudit(entry: ShieldAuditEntry, auditPath = shieldAuditPath()) {
  try {
    mkdirSync(dirname(auditPath), { recursive: true });
    appendFileSync(auditPath, JSON.stringify(entry) + '\n');
  } catch {
  }
}

export function readShieldAudit(limit = 50, auditPath = shieldAuditPath()): ShieldAuditEntry[] {
  try {
    const rows = readFileSync(auditPath, 'utf8').trim().split('\n').filter(Boolean)
      .map((line) => { try { return JSON.parse(line) as ShieldAuditEntry; } catch { return null; } })
      .filter((row): row is ShieldAuditEntry => Boolean(row));
    return rows.slice(-Math.max(1, limit));
  } catch {
    return [];
  }
}

function shellTokens(command: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: string | null = null;
  let escaped = false;
  const push = () => { if (current) tokens.push(current); current = ''; };
  for (const ch of command) {
    if (escaped) { current += ch; escaped = false; continue; }
    if (ch === '\\' && quote !== "'") { escaped = true; continue; }
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (/\s/.test(ch)) { push(); continue; }
    if (ch === ';' || ch === '|' || ch === '&') {
      push();
      tokens.push(ch);
      continue;
    }
    current += ch;
  }
  push();
  return tokens;
}

function commandSegments(tokens: string[]): string[][] {
  const segments: string[][] = [[]];
  for (const token of tokens) {
    if (token === ';' || token === '|' || token === '&') {
      if (segments.at(-1)?.length) segments.push([]);
      continue;
    }
    segments.at(-1)?.push(token);
  }
  return segments.filter((segment) => segment.length);
}

function flagLetters(token: string): string {
  if (!token.startsWith('-') || token.startsWith('--')) return '';
  return token.slice(1).replace(/[^A-Za-z]/g, '');
}

function rmTargetDangerous(target: string): boolean {
  let clean = target.replace(/\/+$/g, '') || '/';
  while (clean.startsWith('./')) clean = clean.slice(2) || '.';
  if (['/', '~', '$HOME', '${HOME}', '.', '..', '.git', '/Users', '/etc', '/var', '/System', '/bin', '/usr', '/Library'].includes(clean)) return true;
  if (/^\/\*(?:$|\/)/.test(target) || target === '/*') return true;
  return false;
}

function dangerousRm(tokens: string[]): string | null {
  if (tokens[0] !== 'rm' && tokens[1] !== 'rm' && tokens[2] !== 'rm') return null;
  const rmIndex = tokens.indexOf('rm');
  let recursive = false;
  let force = false;
  const targets: string[] = [];
  let endFlags = false;
  for (const token of tokens.slice(rmIndex + 1)) {
    if (token === '--') { endFlags = true; continue; }
    if (!endFlags && token.startsWith('--')) {
      if (token === '--recursive') recursive = true;
      if (token === '--force') force = true;
      continue;
    }
    if (!endFlags && token.startsWith('-') && token !== '-') {
      const letters = flagLetters(token);
      if (/[rR]/.test(letters)) recursive = true;
      if (/f/.test(letters)) force = true;
      continue;
    }
    targets.push(token);
  }
  if (!recursive || !force) return null;
  const target = targets.find(rmTargetDangerous);
  return target ? `rm -rf targets catastrophic path ${target}` : null;
}

function dangerousGit(tokens: string[]): string | null {
  const gitIndex = tokens.indexOf('git');
  if (gitIndex < 0) return null;
  let subIndex = gitIndex + 1;
  while (subIndex < tokens.length) {
    const token = tokens[subIndex];
    if (['-C', '-c', '--git-dir', '--work-tree', '--namespace'].includes(token)) { subIndex += 2; continue; }
    if (/^(?:--git-dir|--work-tree|--namespace)=/.test(token) || token.startsWith('--')) { subIndex += 1; continue; }
    break;
  }
  const sub = tokens[subIndex];
  const args = tokens.slice(subIndex + 1);
  if (sub === 'push') {
    if (args.includes('--force') || args.some((arg) => /^-[^-]/.test(arg) && arg.includes('f'))) return 'git push uses force';
    if (args.some((arg) => arg.startsWith('--force-with-lease')) && args.some((arg) => /^(?:.+:)?(?:main|master)$/.test(arg) || arg === 'HEAD:main' || arg === 'HEAD:master')) return 'git push force-with-lease targets main/master';
  }
  if (sub === 'reset' && args.includes('--hard')) return 'git reset --hard discards work';
  if (sub === 'clean') {
    const letters = args.filter((arg) => arg.startsWith('-') && !arg.startsWith('--')).map(flagLetters).join('');
    const long = new Set(args);
    const force = letters.includes('f') || long.has('--force');
    const directories = letters.includes('d') || long.has('--directories') || letters.includes('x');
    if (force && directories) return 'git clean force-deletes untracked files';
  }
  return null;
}

function sensitiveShellTarget(command: string): boolean {
  const sensitive = /(?:~\/\.ssh\/|\$HOME\/\.ssh\/|\/\.ssh\/|~\/\.aws\/credentials|\.aws\/credentials|credentials\.toml|\/etc\/passwd|\/etc\/shadow)/i;
  if (!sensitive.test(command)) return false;
  return /(?:^|\s)(?:cat|cp|scp|rsync|curl|wget|nc|ncat|tee)\b/.test(command) || />\s*(?:~|\$HOME|[^\s]*(?:credentials\.toml|\.ssh\/|\.aws\/credentials|\/etc\/passwd|\/etc\/shadow))/.test(command);
}

function commandShieldHit(command: string): { ruleId: string; reason: string } | null {
  for (const segment of commandSegments(shellTokens(command))) {
    const rm = dangerousRm(segment);
    if (rm) return { ruleId: 'catastrophic-rm', reason: `Safety Shield blocked ${rm}` };
    const git = dangerousGit(segment);
    if (git) return { ruleId: 'destructive-git', reason: `Safety Shield blocked ${git}` };
  }
  const patterns: Array<[RegExp, string, string]> = [
    [/\bmkfs\b/i, 'raw-disk-destructor', 'mkfs can destroy a disk'],
    [/\bdd\b[^;\n]*\bof=\/dev\//i, 'raw-disk-destructor', 'dd writes directly to a device'],
    [/chmod\s+-R\s+777\s+\//i, 'unsafe-permission-reset', 'recursive chmod 777 from root is unsafe'],
    [/:\(\)\s*\{/i, 'fork-bomb', 'fork bomb pattern detected'],
    [/\bDROP\s+(?:DATABASE|SCHEMA|TABLE)\b/i, 'destructive-database', 'destructive database DDL detected'],
    [/\bTRUNCATE\s+TABLE\b/i, 'destructive-database', 'TRUNCATE TABLE destroys rows'],
    [/\bterraform\s+destroy\b/i, 'destructive-infrastructure', 'terraform destroy is destructive'],
    [/\bkubectl\s+delete\s+(?:namespace|ns)\b/i, 'destructive-infrastructure', 'namespace deletion is destructive'],
    [/\baws\s+s3\s+rb\b[^\n]*--force/i, 'destructive-infrastructure', 'forced S3 bucket removal is destructive'],
  ];
  for (const [pattern, ruleId, reason] of patterns) if (pattern.test(command)) return { ruleId, reason: `Safety Shield blocked ${reason}` };
  if (sensitiveShellTarget(command)) return { ruleId: 'credential-file-access', reason: 'Safety Shield blocked shell access that can overwrite or exfiltrate credential files' };
  return null;
}

function normalizeFilePath(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 500) : null;
}

function sensitiveWritePath(path: string): boolean {
  const expanded = path.replace(/^~(?=\/)/, `${homedir()}`);
  return sensitiveWritePattern.test(expanded) || sensitiveWritePattern.test(path);
}

export function evaluateSafetyShield(toolName: string | null, toolInput: Record<string, unknown>, opts: { mode: SafetyShieldMode; projectDir?: string | null }): ShieldVerdict {
  if (opts.mode === 'off') return { action: 'allow', ruleId: null, reason: null };
  let hit: { ruleId: string; reason: string } | null = null;
  if (toolName === 'exec') {
    const command = typeof toolInput.command === 'string' ? toolInput.command : '';
    hit = command ? commandShieldHit(command) : null;
  } else if (toolName && ['write', 'edit', 'apply_patch'].includes(toolName)) {
    const path = normalizeFilePath(toolInput.file_path ?? toolInput.path);
    if (path && sensitiveWritePath(path)) hit = { ruleId: 'credential-file-write', reason: `Safety Shield blocked write to credential-sensitive path ${path}` };
  }
  if (!hit) return { action: 'allow', ruleId: null, reason: null };
  return { action: opts.mode === 'protect' ? 'block' : 'warn', ruleId: hit.ruleId, reason: hit.reason };
}

function normalizedTarget(entry: ToolTraceEntry): string {
  return String(entry.target ?? '').replace(/\s+/g, ' ').trim();
}

function entryFile(entry: ToolTraceEntry): string | null {
  return entry.filePath ?? (entry.toolName && ['edit', 'write', 'apply_patch'].includes(entry.toolName) ? entry.target : null);
}

function normalizedRepetitionText(value: unknown, depth = 0): string | null {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    if (depth >= 4) return null;
    const parts = value.slice(0, 12).map((entry) => normalizedRepetitionText(entry, depth + 1)).filter((entry): entry is string => Boolean(entry));
    return parts.length ? parts.join('\n') : null;
  }
  if (!value || typeof value !== 'object' || depth >= 4) return null;
  const object = value as Record<string, unknown>;
  for (const key of ['output', 'summary', 'content', 'text', 'result', 'stdout', 'stderr', 'message']) {
    const text = normalizedRepetitionText(object[key], depth + 1);
    if (text) return text;
  }
  return null;
}

function repetitionHash(value: unknown, minChars: number): string | null {
  const raw = normalizedRepetitionText(value);
  if (!raw) return null;
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (normalized.length < minChars) return null;
  return createHash('sha256').update(normalized).digest('hex').slice(0, 12);
}

function toolRepetitionSource(response: Record<string, unknown>): unknown {
  for (const key of ['output', 'summary', 'content', 'result', 'stdout', 'stderr', 'text']) {
    if (response[key] != null) return response[key];
  }
  return response;
}

function detectVerbatimRepetition(hashes: string[] | undefined, policy: Pick<PedPolicy, 'doomLoop' | 'doomLoopRepeatThreshold'>): DoomLoopVerdict {
  const quiet: DoomLoopVerdict = { triggered: false, kind: null, detail: null, count: 0 };
  if (policy.doomLoop === 'off') return quiet;
  const threshold = Math.max(2, policy.doomLoopRepeatThreshold);
  const tail = (hashes ?? []).slice(-threshold);
  if (tail.length < threshold || !tail[0] || !tail.every((hash) => hash === tail[0])) return quiet;
  return {
    triggered: true,
    kind: 'verbatim_repeat',
    detail: `the same substantive output was repeated verbatim ${threshold} times consecutively`,
    count: threshold,
  };
}

export function detectDoomLoop(recentTools: ToolTraceEntry[], editedSinceVerify: boolean, policy: Pick<PedPolicy, 'doomLoop' | 'doomLoopRepeatThreshold' | 'doomLoopEditChurnThreshold'>): DoomLoopVerdict {
  const quiet: DoomLoopVerdict = { triggered: false, kind: null, detail: null, count: 0 };
  if (policy.doomLoop === 'off') return quiet;
  const threshold = Math.max(2, policy.doomLoopRepeatThreshold);
  const lastExec = [...recentTools].reverse().find((entry) => entry.toolName === 'exec' && !entry.ok);
  if (lastExec) {
    const target = normalizedTarget(lastExec);
    let trailing = 0;
    for (let index = recentTools.length - 1; index >= 0; index -= 1) {
      const entry = recentTools[index];
      if (entry.toolName !== 'exec' || entry.ok) break;
      if (normalizedTarget(entry) !== target && !(lastExec.errorHash && entry.errorHash === lastExec.errorHash)) break;
      trailing += 1;
    }
    const repeatedHashCount = lastExec.errorHash
      ? recentTools.slice(-5).filter((entry) => entry.toolName === 'exec' && !entry.ok && entry.errorHash === lastExec.errorHash).length
      : 0;
    const count = Math.max(trailing, repeatedHashCount);
    if (count >= threshold) return { triggered: true, kind: 'repeat_failure', detail: `same exec failure repeated ${count} times${target ? `: ${target.slice(0, 120)}` : ''}`, count };
  }
  if (editedSinceVerify) {
    const counts = new Map<string, number>();
    for (const entry of recentTools.slice(-8)) {
      if (!entry.toolName || !['edit', 'write', 'apply_patch'].includes(entry.toolName)) continue;
      const file = entryFile(entry);
      if (!file) continue;
      counts.set(file, (counts.get(file) ?? 0) + 1);
    }
    const [file, count] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? [];
    if (file && count >= policy.doomLoopEditChurnThreshold) return { triggered: true, kind: 'edit_churn', detail: `${file} edited ${count} times without a successful verification`, count };
  }
  let failureStreak = 0;
  for (let index = recentTools.length - 1; index >= 0; index -= 1) {
    if (recentTools[index].ok) break;
    failureStreak += 1;
  }
  if (failureStreak >= 4) return { triggered: true, kind: 'failure_streak', detail: `${failureStreak} consecutive tool calls failed`, count: failureStreak };
  return quiet;
}

function git(args: string[], cwd: string) {
  return spawnSync('git', args, { cwd, timeout: 1500, encoding: 'utf8', maxBuffer: 512 * 1024 });
}

export function captureGitSnapshot(cwd: string | null | undefined): GitSnapshot | null {
  if (!cwd) return null;
  try {
    const inside = git(['rev-parse', '--is-inside-work-tree'], cwd);
    if (inside.status !== 0 || !String(inside.stdout).includes('true')) return null;
    const branchResult = git(['branch', '--show-current'], cwd);
    const headResult = git(['rev-parse', 'HEAD'], cwd);
    const statusResult = git(['status', '--porcelain=v1', '--untracked-files=normal'], cwd);
    let diffResult = git(['diff', '--stat', 'HEAD', '--'], cwd);
    if (diffResult.status !== 0) diffResult = git(['diff', '--stat'], cwd);
    const lines = statusResult.status === 0 ? String(statusResult.stdout).split('\n').filter(Boolean) : [];
    const dirtyFiles = lines.slice(0, 25).map((line) => {
      const path = line.slice(3).trim();
      return path.includes(' -> ') ? path.split(' -> ').at(-1) ?? path : path;
    });
    return {
      capturedAt: nowIso(),
      branch: branchResult.status === 0 ? cleanBoundedString(branchResult.stdout, 160) : null,
      head: headResult.status === 0 ? cleanBoundedString(headResult.stdout, 80) : null,
      dirtyFiles,
      dirtyCount: lines.length,
      diffStat: diffResult.status === 0 && String(diffResult.stdout ?? '').trim() ? String(diffResult.stdout).trim().slice(0, 400) : null,
    };
  } catch {
    return null;
  }
}

function clip(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

function listLines(items: string[], empty: string): string {
  return items.length ? items.map((item) => `- ${item}`).join('\n') : `- ${empty}`;
}

export function formatContinuityContext(capsule: SessionCapsule, eventName: 'PostCompaction' | 'SessionStart', summary?: string | null): string {
  const git = capsule.git;
  const lines = [
    'Devin++ Continuity Capsule',
    `Event: ${eventName}`,
    '',
    'Mission Contract',
    capsule.mission ?? 'No pinned mission recorded. Reconstruct the objective from the workspace and latest user instructions before acting.',
    '',
    'Git Ground Truth',
    `branch: ${git?.branch ?? 'unknown'}`,
    `head: ${git?.head ?? 'unknown'}`,
    `dirtyCount: ${git?.dirtyCount ?? 0}`,
    listLines(git?.dirtyFiles ?? [], 'no dirty files observed'),
    git?.diffStat ? `diffStat:\n${git.diffStat}` : 'diffStat: none observed',
    '',
    'Recently Modified Files',
    listLines(capsule.touchedFiles.slice(-15), 'none recorded'),
    '',
    'Verification Status',
    `lastVerifiedAt: ${capsule.lastVerifiedAt ?? 'never'}`,
    `lastVerifyOk: ${capsule.lastVerifyOk == null ? 'unknown' : capsule.lastVerifyOk}`,
    `lastVerifyCommand: ${capsule.lastVerifyCommand ?? 'none'}`,
    `editedSinceVerify: ${capsule.editedSinceVerify}`,
    '',
    'Pinned Decisions',
    listLines(capsule.decisions, 'none recorded'),
    '',
    'Do-Not-Touch Constraints',
    listLines(capsule.doNotTouch, 'none recorded'),
  ];
  if (summary) lines.splice(2, 0, `Compaction Summary\n${summary}`, '');
  lines.push('', 'Anti-truncation invariant: context pressure is a budgeting signal, never permission to abandon acceptance criteria, skip verification, lower quality, or claim unverified completion.');
  return clip(lines.join('\n'), 2499);
}

function defaultRunCommand(cmd: string, cwd: string, timeoutMs: number) {
  const result = spawnSync('sh', ['-lc', cmd], { cwd, timeout: timeoutMs, maxBuffer: 512 * 1024, encoding: 'utf8' });
  return {
    status: typeof result.status === 'number' ? result.status : 1,
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? result.error?.message ?? ''),
    timedOut: (result as any).timedOut === true || (result.error as any)?.code === 'ETIMEDOUT' || /timed out/i.test(String(result.error?.message ?? '')),
  };
}

function hashFailureTail(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim().toLowerCase();
  return createHash('sha256').update(normalized).digest('hex').slice(0, 24);
}

export function evaluateFinishGate(capsule: SessionCapsule, rule: FinishGateRule, opts: { cwd: string; runCommand?: (cmd: string, cwd: string, timeoutMs: number) => { status: number; stdout: string; stderr: string; timedOut?: boolean } }): FinishGateEvaluation {
  if (!rule.enabled) return { decision: 'allow', status: 'skipped', reason: 'gate disabled', nextLoops: capsule.stopGate.loops, errorHash: null };
  if (!capsule.editedSinceVerify) return { decision: 'allow', status: 'skipped', reason: 'no edits since last verification', nextLoops: 0, errorHash: null };
  if (capsule.stopGate.loops >= rule.maxLoops) return { decision: 'allow', status: 'circuit_broken', reason: `finish gate loop budget exhausted (${capsule.stopGate.loops}/${rule.maxLoops})`, nextLoops: capsule.stopGate.loops, errorHash: capsule.stopGate.lastErrorHash };
  const run = opts.runCommand ?? defaultRunCommand;
  const result = run(rule.command, opts.cwd, rule.timeoutSec * 1000);
  if (result.status === 0 && result.timedOut !== true) {
    return { decision: 'allow', status: 'passed', reason: `passed: ${rule.command}`, nextLoops: 0, errorHash: null };
  }
  const combined = `${result.stderr ?? ''}\n${result.stdout ?? ''}`.trim();
  const outputTail = redactHookSecrets(combined).slice(-1200);
  const errorHash = hashFailureTail(outputTail || `exit ${result.status}${result.timedOut ? ' timeout' : ''}`);
  const nextLoops = capsule.stopGate.loops + 1;
  if (errorHash === capsule.stopGate.lastErrorHash || nextLoops >= rule.maxLoops) {
    return { decision: 'allow', status: 'circuit_broken', reason: `circuit breaker triggered after repeated/max failure for \`${rule.command}\``, nextLoops, errorHash, outputTail };
  }
  return { decision: 'block', status: 'blocked', reason: `Devin++ Finish Gate failed (\`${rule.command}\`, exit ${result.status}, attempt ${nextLoops}/${rule.maxLoops}):\n${outputTail}\nFix the root cause and re-verify before stopping.`, nextLoops, errorHash, outputTail };
}

function transcriptLines(recentMessages: Array<{ role: string; text: string }> | undefined): string[] {
  if (!recentMessages?.length) return [];
  const user = [...recentMessages].reverse().find((message) => message.role === 'user');
  const assistant = [...recentMessages].reverse().find((message) => message.role === 'assistant');
  const lines: string[] = [];
  if (user) lines.push(`last user: ${cleanBoundedString(user.text, 500)}`);
  if (assistant) lines.push(`last assistant: ${cleanBoundedString(assistant.text, 500)}`);
  return lines;
}

export function buildFreshHandoffPrompt(opts: { sessionId: string; cwd: string; capsule?: SessionCapsule | null; recentMessages?: Array<{ role: string; text: string }>; verifyCommand?: string | null; extraNote?: string | null }): string {
  const capsule = opts.capsule ?? null;
  const git = captureGitSnapshot(opts.cwd) ?? capsule?.git ?? null;
  const lines = [
    'Devin++ fresh-session handoff',
    `session: ${opts.sessionId}`,
    `cwd: ${opts.cwd}`,
    '',
    'Mission',
    capsule?.mission ?? 'Reconstruct the mission from the repository, existing artifacts, and latest user-visible instructions.',
    '',
    'Live Git Snapshot',
    `branch: ${git?.branch ?? 'unknown'}`,
    `head: ${git?.head ?? 'unknown'}`,
    `dirtyCount: ${git?.dirtyCount ?? 0}`,
    listLines(git?.dirtyFiles ?? [], 'no dirty files observed'),
    git?.diffStat ? `diffStat:\n${git.diffStat}` : 'diffStat: none observed',
    '',
    'Touched Files',
    listLines(capsule?.touchedFiles.slice(-15) ?? [], 'none recorded'),
    '',
    'Last Checks',
    `lastVerifiedAt: ${capsule?.lastVerifiedAt ?? 'never'}`,
    `lastVerifyOk: ${capsule?.lastVerifyOk == null ? 'unknown' : capsule.lastVerifyOk}`,
    `lastVerifyCommand: ${capsule?.lastVerifyCommand ?? opts.verifyCommand ?? 'none'}`,
    `editedSinceVerify: ${capsule?.editedSinceVerify === true}`,
    '',
    'Pinned Decisions',
    listLines(capsule?.decisions ?? [], 'none recorded'),
    '',
    'Do Not Touch',
    listLines(capsule?.doNotTouch ?? [], 'none recorded'),
    '',
    'Recent Transcript Evidence',
    ...transcriptLines(opts.recentMessages),
    '',
    'Continuation Instructions',
    `Continue in place. Inspect real artifacts before editing. Do not redo completed work. ${opts.verifyCommand ? `Run \`${opts.verifyCommand}\` before claiming completion.` : 'Run the project verification gate before claiming completion.'}`,
    'Context pressure is a budgeting signal, never permission to abandon acceptance criteria or skip verification.',
  ];
  if (opts.extraNote) lines.push('', `Extra Note\n${opts.extraNote}`);
  return clip(lines.join('\n'), 6000);
}

function toolTarget(toolName: string | null, input: Record<string, unknown>): string | null {
  const raw = toolName === 'exec' ? input.command : input.file_path ?? input.path ?? input.pattern ?? input.command;
  return typeof raw === 'string' ? cleanBoundedString(redactHookSecrets(raw), 500) : null;
}

function traceEntry(payload: Record<string, unknown>): ToolTraceEntry {
  const toolName = typeof payload.tool_name === 'string' ? payload.tool_name : null;
  const input = payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input as Record<string, unknown> : {};
  const response = payload.tool_response && typeof payload.tool_response === 'object' ? payload.tool_response as Record<string, unknown> : {};
  const error = typeof response.error === 'string' && response.error ? response.error : typeof response.output === 'string' && response.success === false ? response.output : null;
  return {
    at: nowIso(),
    toolName,
    target: toolTarget(toolName, input),
    ok: response.success !== false,
    errorHash: error ? hashFailureTail(redactHookSecrets(String(error)).slice(-1200)) : null,
    filePath: toolName && ['edit', 'write', 'apply_patch'].includes(toolName) ? normalizeFilePath(input.file_path ?? input.path) : null,
  };
}

function pushUniqueBounded(list: string[], value: string | null, maxEntries: number) {
  if (!value) return;
  const existing = list.indexOf(value);
  if (existing >= 0) list.splice(existing, 1);
  list.push(value);
  while (list.length > maxEntries) list.shift();
}

function looksLikeVerifyCommand(command: string | null): boolean {
  if (!command) return false;
  return /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|verify|typecheck|lint|build)\b|\bpytest\b|\bpython3?\s+-m\s+unittest\b|\bcargo\s+test\b|\bgo\s+test\b|\bmake\s+(?:test|check|verify)\b/.test(command);
}

function pushRecent<T>(list: T[], item: T, maxEntries: number) {
  list.push(item);
  while (list.length > maxEntries) list.shift();
}

function extractContextPct(payload: Record<string, unknown>): number | null {
  const candidates = [
    payload.context_usage_percent,
    payload.context_pct,
    payload.contextPct,
    payload.context_percent,
    payload.contextPercent,
    (payload.context as any)?.pct,
    (payload.context as any)?.percent,
    (payload.context_usage as any)?.pct,
    (payload.contextUsage as any)?.pct,
  ];
  for (const candidate of candidates) {
    const n = Number(candidate);
    if (Number.isFinite(n) && n >= 0) return n <= 1 ? n * 100 : n;
  }
  const used = Number(payload.context_tokens ?? (payload.context_usage as any)?.used ?? (payload.contextUsage as any)?.used ?? (payload.context as any)?.used);
  const size = Number(payload.context_window_size ?? (payload.context_usage as any)?.size ?? (payload.contextUsage as any)?.size ?? (payload.context as any)?.size);
  if (Number.isFinite(used) && Number.isFinite(size) && size > 0) return used / size * 100;
  return null;
}

function contextOutput(eventName: string, additionalContext: string) {
  return { hookSpecificOutput: { hookEventName: eventName, additionalContext } };
}

function doomIntervention(verdict: DoomLoopVerdict, mode: DoomLoopMode): string {
  const strength = mode === 'intervene' ? 'Stop repeating the same action now.' : 'Caution: a possible doom loop is forming.';
  if (verdict.kind === 'verbatim_repeat') return `Devin++ doom-loop detection (verbatim_repeat): ${verdict.detail}. ${strength} Break the repetition loop: do not restate, reread, or rerun the identical output; either take a materially different next step or ask the user for direction.`;
  return `Devin++ doom-loop detection (${verdict.kind}): ${verdict.detail}. ${strength} Inspect the root cause, compare the actual error or diff, choose a materially different next step, and run the relevant verification before continuing. Do not retry the identical action unchanged.`;
}

function gateStatusFor(capsule: SessionCapsule): LiveHookStatus['gateStatus'] {
  if (!capsule.stopGate.command && !capsule.stopGate.status && capsule.stopGate.loops === 0) return null;
  return {
    status: capsule.stopGate.status ?? 'unknown',
    command: capsule.stopGate.command,
    loops: capsule.stopGate.loops,
    updatedAt: capsule.stopGate.updatedAt,
  };
}

export function processHookEvent(payload: Record<string, unknown>, opts: {
  policy?: PedPolicy;
  capsuleDir?: string;
  liveStatusDir?: string;
  shieldAuditPath?: string;
  projectDir?: string | null;
  pid?: number | null;
  nowMs?: number;
  runCommand?: (cmd: string, cwd: string, timeoutMs: number) => { status: number; stdout: string; stderr: string; timedOut?: boolean };
} = {}): HookProcessResult {
  const empty = { status: null, capsule: null, output: null, shield: null, doomLoop: null, finishGate: null };
  const sessionId = typeof payload.session_id === 'string' ? payload.session_id : null;
  const eventName = typeof payload.hook_event_name === 'string' ? payload.hook_event_name : null;
  if (!sessionId || !validSessionId(sessionId) || !eventName) return empty;
  const policy = opts.policy ?? loadPedPolicy();
  const capsuleDirectory = opts.capsuleDir ?? capsulesDir();
  const capsule = readCapsule(sessionId, capsuleDirectory) ?? emptyCapsule(sessionId);
  const input = payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input as Record<string, unknown> : {};
  const toolName = typeof payload.tool_name === 'string' ? payload.tool_name : null;
  const projectDir = cleanBoundedString(payload.project_dir ?? payload.cwd, 500) ?? opts.projectDir ?? (process.env.DEVIN_PROJECT_DIR || null) ?? capsule.projectDir;
  if (projectDir) capsule.projectDir = projectDir;
  let output: Record<string, unknown> | null = null;
  let shield: ShieldVerdict | null = null;
  let doomLoop: DoomLoopVerdict | null = null;
  let finishGate: FinishGateEvaluation | null = null;

  if (eventName === 'UserPromptSubmit' && !capsule.pinnedMission && !capsule.mission && typeof payload.prompt === 'string') {
    capsule.mission = cleanBoundedString(redactHookSecrets(payload.prompt), 1200);
  }

  if (eventName === 'PreToolUse') {
    shield = evaluateSafetyShield(toolName, input, { mode: policy.safetyShield, projectDir });
    if (shield.action !== 'allow' && shield.ruleId && shield.reason) {
      if (shield.action === 'block') capsule.shieldBlocks += 1;
      appendShieldAudit({
        at: nowIso(),
        sessionId,
        toolName,
        action: shield.action,
        ruleId: shield.ruleId,
        reason: shield.reason,
        target: toolTarget(toolName, input),
        projectDir: capsule.projectDir,
      }, opts.shieldAuditPath ?? shieldAuditPath());
      output = shield.action === 'block'
        ? { decision: 'block', reason: shield.reason }
        : contextOutput(eventName, `${shield.reason}. Proceed only if the user explicitly intended this exact operation.`);
    }
  }

  if (eventName === 'PostToolUse') {
    const trace = traceEntry(payload);
    const response = payload.tool_response && typeof payload.tool_response === 'object' ? payload.tool_response as Record<string, unknown> : {};
    const outputHash = repetitionHash(toolRepetitionSource(response), 48);
    if (outputHash) {
      capsule.recentOutputHashes = Array.isArray(capsule.recentOutputHashes) ? capsule.recentOutputHashes : [];
      pushRecent(capsule.recentOutputHashes, outputHash, 8);
    }
    pushRecent(capsule.recentTools, trace, 15);
    if (trace.filePath) {
      if (trace.ok) pushUniqueBounded(capsule.touchedFiles, trace.filePath, 40);
      capsule.editedSinceVerify = true;
    }
    const matchedGate = findMatchingFinishGate(policy, sessionId, projectDir);
    if (toolName === 'exec' && trace.target && (looksLikeVerifyCommand(trace.target) || (matchedGate && trace.target === matchedGate.command))) {
      capsule.lastVerifiedAt = trace.at;
      capsule.lastVerifyOk = trace.ok;
      capsule.lastVerifyCommand = trace.target;
      if (trace.ok) capsule.editedSinceVerify = false;
      pushRecent(capsule.recentChecks, { at: trace.at, command: trace.target, ok: trace.ok, status: trace.ok ? 0 : 1, outputTail: null }, 10);
    }
    const toolDoomLoop = detectDoomLoop(capsule.recentTools, capsule.editedSinceVerify, policy);
    const verbatimDoomLoop = detectVerbatimRepetition(capsule.recentOutputHashes, policy);
    doomLoop = toolDoomLoop.triggered ? toolDoomLoop : verbatimDoomLoop;
    capsule.doomLoop = doomLoop.triggered ? { active: true, kind: doomLoop.kind, detail: doomLoop.detail } : { active: false, kind: null, detail: null };
    if (doomLoop.triggered) output = contextOutput(eventName, doomIntervention(doomLoop, policy.doomLoop));
  }

  if (eventName === 'PreCompact') {
    capsule.contextPct = extractContextPct(payload);
    capsule.git = captureGitSnapshot(capsule.projectDir ?? opts.projectDir ?? null) ?? capsule.git;
  }

  if (eventName === 'PostCompaction') {
    capsule.compactionCount += 1;
    capsule.git = captureGitSnapshot(capsule.projectDir ?? opts.projectDir ?? null) ?? capsule.git;
    if (policy.continuityCapsule) output = contextOutput(eventName, formatContinuityContext(capsule, 'PostCompaction', typeof payload.summary === 'string' ? redactHookSecrets(payload.summary) : null));
  }

  if (eventName === 'SessionStart') {
    capsule.git = captureGitSnapshot(capsule.projectDir ?? opts.projectDir ?? null) ?? capsule.git;
    if (policy.continuityCapsule && payload.source === 'resume' && (capsule.mission || capsule.touchedFiles.length || capsule.decisions.length || capsule.doNotTouch.length || (capsule.git?.dirtyCount ?? 0) > 0)) output = contextOutput(eventName, formatContinuityContext(capsule, 'SessionStart'));
  }

  if (eventName === 'Stop') {
    const assistantHash = repetitionHash(payload.last_assistant_message ?? payload.assistant_message ?? payload.lastAssistantMessage, 60);
    let verbatimStop: DoomLoopVerdict = { triggered: false, kind: null, detail: null, count: 0 };
    if (assistantHash) {
      capsule.recentOutputHashes = Array.isArray(capsule.recentOutputHashes) ? capsule.recentOutputHashes : [];
      pushRecent(capsule.recentOutputHashes, assistantHash, 8);
      verbatimStop = detectVerbatimRepetition(capsule.recentOutputHashes, policy);
      if (capsule.doomLoop?.kind === 'verbatim_repeat' || capsule.doomLoop?.active !== true) {
        capsule.doomLoop = verbatimStop.triggered
          ? { active: true, kind: verbatimStop.kind, detail: verbatimStop.detail }
          : { active: false, kind: null, detail: null };
      }
    }
    const cwd = capsule.projectDir ?? opts.projectDir ?? (process.env.DEVIN_PROJECT_DIR || null);
    const rule = cwd ? findMatchingFinishGate(policy, sessionId, cwd) : null;
    if (rule && cwd) {
      finishGate = evaluateFinishGate(capsule, rule, { cwd, runCommand: opts.runCommand });
      const at = nowIso();
      capsule.stopGate = {
        loops: finishGate.nextLoops,
        lastErrorHash: finishGate.errorHash,
        command: rule.command,
        status: finishGate.status,
        updatedAt: at,
      };
      if (finishGate.status === 'passed') {
        capsule.editedSinceVerify = false;
        capsule.lastVerifiedAt = at;
        capsule.lastVerifyOk = true;
        capsule.lastVerifyCommand = rule.command;
        capsule.stopGate.lastErrorHash = null;
        pushRecent(capsule.recentChecks, { at, command: rule.command, ok: true, status: 0, outputTail: null }, 10);
      } else if (finishGate.status === 'blocked' || finishGate.status === 'circuit_broken') {
        capsule.lastVerifiedAt = at;
        capsule.lastVerifyOk = false;
        capsule.lastVerifyCommand = rule.command;
        pushRecent(capsule.recentChecks, { at, command: rule.command, ok: false, status: 1, outputTail: finishGate.outputTail ?? null }, 10);
      }
      if (finishGate.decision === 'block') output = { decision: 'block', reason: finishGate.reason };
    }
    if (!output && verbatimStop.triggered) output = contextOutput(eventName, doomIntervention(verbatimStop, policy.doomLoop));
  }

  const writtenCapsule = writeCapsule(capsule, capsuleDirectory);
  const status = recordHookPayload(payload, {
    dir: opts.liveStatusDir,
    pid: opts.pid,
    projectDir,
    nowMs: opts.nowMs,
    statusPatch: {
      doomLoop: writtenCapsule.doomLoop,
      gateStatus: gateStatusFor(writtenCapsule),
      shieldBlocks: writtenCapsule.shieldBlocks,
    },
  });
  return { status, capsule: writtenCapsule, output, shield, doomLoop, finishGate };
}
