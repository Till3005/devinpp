#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const sessionIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DEFAULT_POLICY = {
  continuityCapsule: true,
  safetyShield: 'protect',
  doomLoop: 'intervene',
  doomLoopRepeatThreshold: 3,
  doomLoopEditChurnThreshold: 5,
  refusalFallback: [],
  finishGates: [],
};

function nowIso() {
  return new Date().toISOString();
}

function cleanText(value, maxChars) {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, maxChars) : null;
}

function clip(text, maxChars) {
  return text.length <= maxChars ? text : `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

function redactSecrets(text) {
  return text
    .replace(/((?:x-api-key|authorization)\s*:\s*)(Bearer\s+)?\S+/gi, (_match, prefix, bearer) => `${prefix}${bearer ? 'Bearer ' : ''}[redacted]`)
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/(--(?:token|api-key|apikey|secret|password|passwd|auth)\s+)\S+/gi, '$1[redacted]')
    .replace(/([A-Za-z0-9_.-]*(?:key|token|secret|password|passwd|auth)[A-Za-z0-9_.-]*=)\S+/gi, '$1[redacted]')
    .replace(/\bghp_[A-Za-z0-9]{10,}\b/g, '[redacted]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{8,}\b/g, '[redacted]')
    .replace(/\bsk-(?:proj|ant)-[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[redacted]')
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{8,}\b/g, '[redacted]')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[redacted-private-key]')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*$/g, '[redacted-private-key]');
}

function hashFailureTail(text) {
  const normalized = String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  return createHash('sha256').update(normalized).digest('hex').slice(0, 24);
}

function atomicWriteJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  renameSync(tmp, path);
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function normalizeTarget(target) {
  const clean = String(target ?? '').trim();
  if (clean.length > 1) return clean.replace(/\/+$/g, '') || '/';
  return clean || '/';
}

function sanitizeGate(raw) {
  const scope = raw?.scope === 'session' || raw?.scope === 'cwd' ? raw.scope : null;
  const target = cleanText(raw?.target, 500);
  const command = typeof raw?.command === 'string' ? raw.command.trim().slice(0, 500) : '';
  if (!scope || !target || !command) return null;
  const cleanTarget = scope === 'cwd' ? normalizeTarget(target) : target;
  return {
    id: `${scope}:${cleanTarget}`,
    scope,
    target: cleanTarget,
    command,
    maxLoops: clampInt(raw.maxLoops, 1, 10, 3),
    timeoutSec: clampInt(raw.timeoutSec, 5, 180, 30),
    enabled: raw.enabled !== false,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : nowIso(),
  };
}

function loadPolicy() {
  let raw = {};
  try {
    const path = process.env.DEVINPP_CONFIG_PATH ?? join(homedir(), '.config', 'devinpp', 'config.json');
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    raw = parsed?.ped && typeof parsed.ped === 'object' ? parsed.ped : {};
  } catch {
  }
  const finishGates = [];
  for (const entry of Array.isArray(raw.finishGates) ? raw.finishGates : []) {
    const gate = sanitizeGate(entry);
    if (gate && !finishGates.some((item) => item.id === gate.id)) finishGates.push(gate);
  }
  return {
    continuityCapsule: raw.continuityCapsule !== false,
    safetyShield: ['off', 'warn', 'protect'].includes(raw.safetyShield) ? raw.safetyShield : DEFAULT_POLICY.safetyShield,
    doomLoop: ['off', 'warn', 'intervene'].includes(raw.doomLoop) ? raw.doomLoop : DEFAULT_POLICY.doomLoop,
    doomLoopRepeatThreshold: clampInt(raw.doomLoopRepeatThreshold, 2, 8, DEFAULT_POLICY.doomLoopRepeatThreshold),
    doomLoopEditChurnThreshold: clampInt(raw.doomLoopEditChurnThreshold, 3, 12, DEFAULT_POLICY.doomLoopEditChurnThreshold),
    refusalFallback: Array.isArray(raw.refusalFallback) ? raw.refusalFallback.filter((item) => typeof item === 'string').slice(0, 8) : [],
    finishGates,
  };
}

function findMatchingFinishGate(policy, sessionId, cwd) {
  if (sessionId) {
    const sessionRule = policy.finishGates.find((rule) => rule.enabled && rule.scope === 'session' && rule.target === sessionId);
    if (sessionRule) return sessionRule;
  }
  if (!cwd) return null;
  const cleanCwd = normalizeTarget(cwd);
  const matches = policy.finishGates.filter((rule) => {
    if (!rule.enabled || rule.scope !== 'cwd') return false;
    const target = normalizeTarget(rule.target);
    return cleanCwd === target || cleanCwd.startsWith(target === '/' ? '/' : `${target}/`);
  });
  matches.sort((a, b) => normalizeTarget(b.target).length - normalizeTarget(a.target).length);
  return matches[0] ?? null;
}

function capsulesDir() {
  return process.env.DEVINPP_CAPSULES_DIR ?? join(homedir(), '.config', 'devinpp', 'capsules');
}

function shieldAuditPath() {
  return process.env.DEVINPP_SHIELD_AUDIT_PATH ?? join(homedir(), '.config', 'devinpp', 'shield-audit.jsonl');
}

function emptyCapsule(sessionId) {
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

function boundedString(value, maxChars) {
  if (typeof value !== 'string') return null;
  const clean = value.trim();
  return clean ? clean.slice(0, maxChars) : null;
}

function boundedNumber(value, min, max) {
  if (value == null) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, n));
}

function boundedCounter(value, max = 1_000_000) {
  return Math.max(0, Math.min(max, Math.floor(Number(value) || 0)));
}

function boundedList(value, maxEntries, maxChars) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const entry of value) {
    const clean = cleanText(entry, maxChars);
    if (clean && !out.includes(clean)) out.push(clean);
    if (out.length >= maxEntries) break;
  }
  return out;
}

function sanitizeToolTraceEntry(value) {
  if (!value || typeof value !== 'object') return null;
  return {
    at: boundedString(value.at, 80) ?? new Date(0).toISOString(),
    toolName: boundedString(value.toolName, 100),
    target: boundedString(value.target, 500),
    ok: value.ok !== false,
    errorHash: boundedString(value.errorHash, 128),
    filePath: boundedString(value.filePath, 500),
  };
}

function sanitizeCheckResultEntry(value) {
  if (!value || typeof value !== 'object') return null;
  return {
    at: boundedString(value.at, 80) ?? new Date(0).toISOString(),
    command: boundedString(value.command, 500) ?? '',
    ok: value.ok === true,
    status: boundedCounter(value.status),
    outputTail: boundedString(value.outputTail, 1200),
  };
}

function boundedEntries(value, maxEntries, sanitize) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const entry of value.slice(-maxEntries)) {
    const clean = sanitize(entry);
    if (clean) out.push(clean);
  }
  return out.slice(-maxEntries);
}

function boundedJsonValue(value, depth = 0) {
  if (typeof value === 'string') return value.slice(0, 500);
  if (typeof value === 'number') return Number.isFinite(value) ? Math.max(-1_000_000_000, Math.min(1_000_000_000, value)) : 0;
  if (typeof value === 'boolean' || value == null) return value;
  if (depth >= 2) return null;
  if (Array.isArray(value)) return value.slice(0, 20).map((entry) => boundedJsonValue(entry, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, entry] of Object.entries(value).slice(0, 20)) out[key.slice(0, 80)] = boundedJsonValue(entry, depth + 1);
    return out;
  }
  return null;
}

function boundedUnknownList(value, maxEntries) {
  return Array.isArray(value) ? value.slice(-maxEntries).map((entry) => boundedJsonValue(entry)) : [];
}

function boundedHashList(value, maxEntries = 8) {
  if (!Array.isArray(value)) return [];
  return value.slice(-maxEntries)
    .map((entry) => typeof entry === 'string' ? entry.trim().slice(0, 32) : '')
    .filter((entry) => /^[a-f0-9]{12,32}$/.test(entry));
}

function sanitizeGitSnapshot(value) {
  if (!value || typeof value !== 'object') return null;
  return {
    capturedAt: boundedString(value.capturedAt, 80) ?? new Date(0).toISOString(),
    branch: boundedString(value.branch, 160),
    head: boundedString(value.head, 80),
    dirtyFiles: boundedList(value.dirtyFiles, 25, 400),
    dirtyCount: boundedCounter(value.dirtyCount, 100_000),
    diffStat: boundedString(value.diffStat, 400),
  };
}

function sanitizeCapsule(raw) {
  const sessionId = typeof raw?.sessionId === 'string' ? raw.sessionId : null;
  if (!sessionId || !sessionIdPattern.test(sessionId)) return null;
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

function readCapsule(sessionId) {
  if (!sessionIdPattern.test(sessionId)) return null;
  try {
    return sanitizeCapsule(JSON.parse(readFileSync(join(capsulesDir(), `${sessionId}.json`), 'utf8')));
  } catch {
    return null;
  }
}

function writeCapsule(capsule) {
  if (!sessionIdPattern.test(capsule.sessionId)) throw new Error('invalid session id');
  const clean = sanitizeCapsule({ ...capsule, updatedAt: nowIso() });
  if (!clean) throw new Error('invalid capsule');
  atomicWriteJson(join(capsulesDir(), `${capsule.sessionId}.json`), clean);
  return clean;
}

function appendShieldAudit(entry) {
  try {
    const path = shieldAuditPath();
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, JSON.stringify(entry) + '\n');
  } catch {
  }
}

function shellTokens(command) {
  const tokens = [];
  let current = '';
  let quote = null;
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

function commandSegments(tokens) {
  const segments = [[]];
  for (const token of tokens) {
    if (token === ';' || token === '|' || token === '&') {
      if (segments.at(-1).length) segments.push([]);
      continue;
    }
    segments.at(-1).push(token);
  }
  return segments.filter((segment) => segment.length);
}

function flagLetters(token) {
  if (!token.startsWith('-') || token.startsWith('--')) return '';
  return token.slice(1).replace(/[^A-Za-z]/g, '');
}

function rmTargetDangerous(target) {
  let clean = target.replace(/\/+$/g, '') || '/';
  while (clean.startsWith('./')) clean = clean.slice(2) || '.';
  if (['/', '~', '$HOME', '${HOME}', '.', '..', '.git', '/Users', '/etc', '/var', '/System', '/bin', '/usr', '/Library'].includes(clean)) return true;
  return /^\/\*(?:$|\/)/.test(target) || target === '/*';
}

function dangerousRm(tokens) {
  const rmIndex = tokens.indexOf('rm');
  if (rmIndex < 0 || rmIndex > 2) return null;
  let recursive = false;
  let force = false;
  const targets = [];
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

function dangerousGit(tokens) {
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

function sensitiveShellTarget(command) {
  const sensitive = /(?:~\/\.ssh\/|\$HOME\/\.ssh\/|\/\.ssh\/|~\/\.aws\/credentials|\.aws\/credentials|credentials\.toml|\/etc\/passwd|\/etc\/shadow)/i;
  if (!sensitive.test(command)) return false;
  return /(?:^|\s)(?:cat|cp|scp|rsync|curl|wget|nc|ncat|tee)\b/.test(command) || />\s*(?:~|\$HOME|[^\s]*(?:credentials\.toml|\.ssh\/|\.aws\/credentials|\/etc\/passwd|\/etc\/shadow))/.test(command);
}

function commandShieldHit(command) {
  for (const segment of commandSegments(shellTokens(command))) {
    const rm = dangerousRm(segment);
    if (rm) return { ruleId: 'catastrophic-rm', reason: `Safety Shield blocked ${rm}` };
    const git = dangerousGit(segment);
    if (git) return { ruleId: 'destructive-git', reason: `Safety Shield blocked ${git}` };
  }
  const patterns = [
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

const sensitiveWritePattern = /(?:^|\/)(?:\.npmrc|id_rsa|id_ed25519)$|(?:^|\/|\b)credentials\.toml(?:$|\b)|(?:^|\/)\.ssh(?:\/|$)|(?:^|\/)\.aws\/credentials(?:$|\/)|(?:^|\/)\.gnupg(?:\/|$)/i;

function sensitiveWritePath(path) {
  const expanded = String(path).replace(/^~(?=\/)/, `${homedir()}`);
  return sensitiveWritePattern.test(expanded) || sensitiveWritePattern.test(path);
}

function evaluateSafetyShield(toolName, input, opts) {
  if (opts.mode === 'off') return { action: 'allow', ruleId: null, reason: null };
  let hit = null;
  if (toolName === 'exec') {
    const command = typeof input.command === 'string' ? input.command : '';
    hit = command ? commandShieldHit(command) : null;
  } else if (toolName && ['write', 'edit', 'apply_patch'].includes(toolName)) {
    const path = cleanText(input.file_path ?? input.path, 500);
    if (path && sensitiveWritePath(path)) hit = { ruleId: 'credential-file-write', reason: `Safety Shield blocked write to credential-sensitive path ${path}` };
  }
  if (!hit) return { action: 'allow', ruleId: null, reason: null };
  return { action: opts.mode === 'protect' ? 'block' : 'warn', ruleId: hit.ruleId, reason: hit.reason };
}

function normalizedTraceTarget(entry) {
  return String(entry.target ?? '').replace(/\s+/g, ' ').trim();
}

function normalizedRepetitionText(value, depth = 0) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    if (depth >= 4) return null;
    const parts = value.slice(0, 12).map((entry) => normalizedRepetitionText(entry, depth + 1)).filter(Boolean);
    return parts.length ? parts.join('\n') : null;
  }
  if (!value || typeof value !== 'object' || depth >= 4) return null;
  for (const key of ['output', 'summary', 'content', 'text', 'result', 'stdout', 'stderr', 'message']) {
    const text = normalizedRepetitionText(value[key], depth + 1);
    if (text) return text;
  }
  return null;
}

function repetitionHash(value, minChars) {
  const raw = normalizedRepetitionText(value);
  if (!raw) return null;
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (normalized.length < minChars) return null;
  return createHash('sha256').update(normalized).digest('hex').slice(0, 12);
}

function toolRepetitionSource(response) {
  for (const key of ['output', 'summary', 'content', 'result', 'stdout', 'stderr', 'text']) {
    if (response[key] != null) return response[key];
  }
  return response;
}

function detectVerbatimRepetition(hashes, policy) {
  const quiet = { triggered: false, kind: null, detail: null, count: 0 };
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

function detectDoomLoop(recentTools, editedSinceVerify, policy) {
  const quiet = { triggered: false, kind: null, detail: null, count: 0 };
  if (policy.doomLoop === 'off') return quiet;
  const threshold = Math.max(2, policy.doomLoopRepeatThreshold);
  const lastExec = [...recentTools].reverse().find((entry) => entry.toolName === 'exec' && !entry.ok);
  if (lastExec) {
    const target = normalizedTraceTarget(lastExec);
    let trailing = 0;
    for (let index = recentTools.length - 1; index >= 0; index -= 1) {
      const entry = recentTools[index];
      if (entry.toolName !== 'exec' || entry.ok) break;
      if (normalizedTraceTarget(entry) !== target && !(lastExec.errorHash && entry.errorHash === lastExec.errorHash)) break;
      trailing += 1;
    }
    const repeatedHashCount = lastExec.errorHash
      ? recentTools.slice(-5).filter((entry) => entry.toolName === 'exec' && !entry.ok && entry.errorHash === lastExec.errorHash).length
      : 0;
    const count = Math.max(trailing, repeatedHashCount);
    if (count >= threshold) return { triggered: true, kind: 'repeat_failure', detail: `same exec failure repeated ${count} times${target ? `: ${target.slice(0, 120)}` : ''}`, count };
  }
  if (editedSinceVerify) {
    const counts = new Map();
    for (const entry of recentTools.slice(-8)) {
      if (!entry.toolName || !['edit', 'write', 'apply_patch'].includes(entry.toolName)) continue;
      const file = entry.filePath ?? entry.target;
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

function git(args, cwd) {
  return spawnSync('git', args, { cwd, timeout: 1500, encoding: 'utf8', maxBuffer: 512 * 1024 });
}

function captureGitSnapshot(cwd) {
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
      branch: branchResult.status === 0 ? cleanText(branchResult.stdout, 160) : null,
      head: headResult.status === 0 ? cleanText(headResult.stdout, 80) : null,
      dirtyFiles,
      dirtyCount: lines.length,
      diffStat: diffResult.status === 0 && String(diffResult.stdout ?? '').trim() ? String(diffResult.stdout).trim().slice(0, 400) : null,
    };
  } catch {
    return null;
  }
}

function listLines(items, empty) {
  return items.length ? items.map((item) => `- ${item}`).join('\n') : `- ${empty}`;
}

function formatContinuityContext(capsule, eventName, summary = null) {
  const gitSnapshot = capsule.git;
  const lines = [
    'Devin++ Continuity Capsule',
    `Event: ${eventName}`,
    '',
    'Mission Contract',
    capsule.mission ?? 'No pinned mission recorded. Reconstruct the objective from the workspace and latest user instructions before acting.',
    '',
    'Git Ground Truth',
    `branch: ${gitSnapshot?.branch ?? 'unknown'}`,
    `head: ${gitSnapshot?.head ?? 'unknown'}`,
    `dirtyCount: ${gitSnapshot?.dirtyCount ?? 0}`,
    listLines(gitSnapshot?.dirtyFiles ?? [], 'no dirty files observed'),
    gitSnapshot?.diffStat ? `diffStat:\n${gitSnapshot.diffStat}` : 'diffStat: none observed',
    '',
    'Recently Modified Files',
    listLines((capsule.touchedFiles ?? []).slice(-15), 'none recorded'),
    '',
    'Verification Status',
    `lastVerifiedAt: ${capsule.lastVerifiedAt ?? 'never'}`,
    `lastVerifyOk: ${capsule.lastVerifyOk == null ? 'unknown' : capsule.lastVerifyOk}`,
    `lastVerifyCommand: ${capsule.lastVerifyCommand ?? 'none'}`,
    `editedSinceVerify: ${capsule.editedSinceVerify}`,
    '',
    'Pinned Decisions',
    listLines(capsule.decisions ?? [], 'none recorded'),
    '',
    'Do-Not-Touch Constraints',
    listLines(capsule.doNotTouch ?? [], 'none recorded'),
  ];
  if (summary) lines.splice(2, 0, `Compaction Summary\n${summary}`, '');
  lines.push('', 'Anti-truncation invariant: context pressure is a budgeting signal, never permission to abandon acceptance criteria, skip verification, lower quality, or claim unverified completion.');
  return clip(lines.join('\n'), 2499);
}

function evaluateFinishGate(capsule, rule, opts) {
  if (!rule.enabled) return { decision: 'allow', status: 'skipped', reason: 'gate disabled', nextLoops: capsule.stopGate.loops, errorHash: null };
  if (!capsule.editedSinceVerify) return { decision: 'allow', status: 'skipped', reason: 'no edits since last verification', nextLoops: 0, errorHash: null };
  if (capsule.stopGate.loops >= rule.maxLoops) return { decision: 'allow', status: 'circuit_broken', reason: `finish gate loop budget exhausted (${capsule.stopGate.loops}/${rule.maxLoops})`, nextLoops: capsule.stopGate.loops, errorHash: capsule.stopGate.lastErrorHash };
  const result = spawnSync('sh', ['-lc', rule.command], { cwd: opts.cwd, timeout: rule.timeoutSec * 1000, maxBuffer: 512 * 1024, encoding: 'utf8' });
  const status = typeof result.status === 'number' ? result.status : 1;
  const stdout = String(result.stdout ?? '');
  const stderr = String(result.stderr ?? result.error?.message ?? '');
  const timedOut = result.timedOut === true || result.error?.code === 'ETIMEDOUT' || /timed out/i.test(String(result.error?.message ?? ''));
  if (status === 0 && !timedOut) return { decision: 'allow', status: 'passed', reason: `passed: ${rule.command}`, nextLoops: 0, errorHash: null };
  const combined = `${stderr}\n${stdout}`.trim();
  const outputTail = redactSecrets(combined).slice(-1200);
  const errorHash = hashFailureTail(outputTail || `exit ${status}${timedOut ? ' timeout' : ''}`);
  const nextLoops = capsule.stopGate.loops + 1;
  if (errorHash === capsule.stopGate.lastErrorHash || nextLoops >= rule.maxLoops) {
    return { decision: 'allow', status: 'circuit_broken', reason: `circuit breaker triggered after repeated/max failure for \`${rule.command}\``, nextLoops, errorHash, outputTail };
  }
  return { decision: 'block', status: 'blocked', reason: `Devin++ Finish Gate failed (\`${rule.command}\`, exit ${status}, attempt ${nextLoops}/${rule.maxLoops}):\n${outputTail}\nFix the root cause and re-verify before stopping.`, nextLoops, errorHash, outputTail };
}

function toolTarget(toolName, input) {
  const raw = toolName === 'exec' ? input.command : input.file_path ?? input.path ?? input.pattern ?? input.command;
  return typeof raw === 'string' ? cleanText(redactSecrets(raw), 500) : null;
}

function traceEntry(payload) {
  const toolName = typeof payload.tool_name === 'string' ? payload.tool_name : null;
  const input = payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : {};
  const response = payload.tool_response && typeof payload.tool_response === 'object' ? payload.tool_response : {};
  const error = typeof response.error === 'string' && response.error ? response.error : typeof response.output === 'string' && response.success === false ? response.output : null;
  return {
    at: nowIso(),
    toolName,
    target: toolTarget(toolName, input),
    ok: response.success !== false,
    errorHash: error ? hashFailureTail(redactSecrets(String(error)).slice(-1200)) : null,
    filePath: toolName && ['edit', 'write', 'apply_patch'].includes(toolName) ? cleanText(input.file_path ?? input.path, 500) : null,
  };
}

function pushRecent(list, item, maxEntries) {
  list.push(item);
  while (list.length > maxEntries) list.shift();
}

function pushUniqueBounded(list, value, maxEntries) {
  if (!value) return;
  const existing = list.indexOf(value);
  if (existing >= 0) list.splice(existing, 1);
  list.push(value);
  while (list.length > maxEntries) list.shift();
}

function looksLikeVerifyCommand(command) {
  if (!command) return false;
  return /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|verify|typecheck|lint|build)\b|\bpytest\b|\bpython3?\s+-m\s+unittest\b|\bcargo\s+test\b|\bgo\s+test\b|\bmake\s+(?:test|check|verify)\b/.test(command);
}

function extractContextPct(payload) {
  const candidates = [
    payload.context_usage_percent,
    payload.context_pct,
    payload.contextPct,
    payload.context_percent,
    payload.contextPercent,
    payload.context?.pct,
    payload.context?.percent,
    payload.context_usage?.pct,
    payload.contextUsage?.pct,
  ];
  for (const candidate of candidates) {
    const n = Number(candidate);
    if (Number.isFinite(n) && n >= 0) return n <= 1 ? n * 100 : n;
  }
  const used = Number(payload.context_tokens ?? payload.context_usage?.used ?? payload.contextUsage?.used ?? payload.context?.used);
  const size = Number(payload.context_window_size ?? payload.context_usage?.size ?? payload.contextUsage?.size ?? payload.context?.size);
  if (Number.isFinite(used) && Number.isFinite(size) && size > 0) return used / size * 100;
  return null;
}

function contextOutput(eventName, additionalContext) {
  return { hookSpecificOutput: { hookEventName: eventName, additionalContext } };
}

function doomIntervention(verdict, mode) {
  const strength = mode === 'intervene' ? 'Stop repeating the same action now.' : 'Caution: a possible doom loop is forming.';
  if (verdict.kind === 'verbatim_repeat') return `Devin++ doom-loop detection (verbatim_repeat): ${verdict.detail}. ${strength} Break the repetition loop: do not restate, reread, or rerun the identical output; either take a materially different next step or ask the user for direction.`;
  return `Devin++ doom-loop detection (${verdict.kind}): ${verdict.detail}. ${strength} Inspect the root cause, compare the actual error or diff, choose a materially different next step, and run the relevant verification before continuing. Do not retry the identical action unchanged.`;
}

function gateStatusFor(capsule) {
  if (!capsule.stopGate.command && !capsule.stopGate.status && capsule.stopGate.loops === 0) return null;
  return {
    status: capsule.stopGate.status ?? 'unknown',
    command: capsule.stopGate.command,
    loops: capsule.stopGate.loops,
    updatedAt: capsule.stopGate.updatedAt,
  };
}

function toolSummary(toolName, input, question = false) {
  if (question) {
    const questions = Array.isArray(input.questions) ? input.questions : [];
    const first = questions[0] && typeof questions[0] === 'object' ? questions[0] : {};
    return cleanText(first.question ?? first.header ?? input.question, 140);
  }
  if (!toolName) return null;
  if (['read', 'edit', 'write'].includes(toolName)) {
    const path = cleanText(input.file_path ?? input.path, 300);
    return path ? cleanText(basename(path), 100) : null;
  }
  if (toolName === 'exec') {
    const command = typeof input.command === 'string' ? redactSecrets(input.command).slice(0, 100) : null;
    return cleanText(command, 100);
  }
  if (toolName === 'grep' || toolName === 'glob') return cleanText(input.pattern, 100);
  if (toolName === 'run_subagent') return cleanText(input.title ?? input.profile, 100);
  return null;
}

function mapHookEventToState(payload) {
  const event = typeof payload.hook_event_name === 'string' ? payload.hook_event_name : null;
  if (!event) return null;
  const toolName = typeof payload.tool_name === 'string' ? payload.tool_name : null;
  const input = payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : {};
  if (event === 'SessionStart') return { state: 'starting', event, toolName: null, toolSummary: null };
  if (event === 'UserPromptSubmit') return { state: 'working', event, toolName: null, toolSummary: null };
  if (event === 'PreCompact') {
    const pct = extractContextPct(payload);
    return { state: 'working', event, toolName: 'compact', toolSummary: pct != null ? `${Math.round(pct)}% context` : 'compacting' };
  }
  if (event === 'PreToolUse') {
    if (toolName === 'ask_user_question') return { state: 'waiting_question', event, toolName, toolSummary: toolSummary(toolName, input, true) };
    return { state: 'working', event, toolName, toolSummary: toolSummary(toolName, input) };
  }
  if (event === 'PostToolUse') return { state: 'working', event, toolName, toolSummary: null };
  if (event === 'PermissionRequest') return { state: 'waiting_permission', event, toolName, toolSummary: toolSummary(toolName, input) };
  if (event === 'Stop') return { state: 'waiting_input', event, toolName: null, toolSummary: null };
  if (event === 'PostCompaction') return { state: 'working', event, toolName: null, toolSummary: null };
  if (event === 'SessionEnd') return { state: 'ended', event, toolName: null, toolSummary: null };
  return null;
}

function recordHookPayload(payload, opts = {}) {
  const sessionId = typeof payload.session_id === 'string' ? payload.session_id : null;
  if (!sessionId || !sessionIdPattern.test(sessionId)) return null;
  if (payload.hook_event_name === 'PostCompaction') {
    const logPath = opts.compactionLogPath ?? join(homedir(), '.config', 'devinpp', 'official-compaction-hooks.jsonl');
    try {
      mkdirSync(dirname(logPath), { recursive: true });
      writeFileSync(logPath, JSON.stringify(payload) + '\n', { flag: 'a' });
    } catch {
    }
  }
  const mapped = mapHookEventToState(payload);
  if (!mapped) return null;
  const nowMs = opts.nowMs ?? Date.now();
  const ts = Math.floor(nowMs / 1000);
  const status = {
    sessionId,
    state: mapped.state,
    rawState: mapped.state,
    event: mapped.event,
    toolName: mapped.toolName,
    toolSummary: mapped.toolSummary,
    promptId: cleanText(payload.prompt_id ?? payload.promptId, 200),
    projectDir: opts.projectDir ?? cleanText(payload.project_dir ?? payload.cwd, 500),
    pid: Number.isInteger(opts.pid) && Number(opts.pid) > 0 ? Number(opts.pid) : null,
    ts,
    updatedAt: new Date(nowMs).toISOString(),
    stale: false,
    ageSec: 0,
    ...(opts.statusPatch ?? {}),
  };
  const dir = opts.dir ?? process.env.DEVINPP_LIVE_STATUS_DIR ?? join(homedir(), '.config', 'devinpp', 'live-status');
  const file = join(dir, `${sessionId}.json`);
  if (mapped.state === 'ended') {
    try { unlinkSync(file); } catch {
    }
    return status;
  }
  try {
    mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(status, null, 2));
    renameSync(tmp, file);
  } catch {
    return null;
  }
  return status;
}

function processHookEvent(payload) {
  const sessionId = typeof payload.session_id === 'string' ? payload.session_id : null;
  const eventName = typeof payload.hook_event_name === 'string' ? payload.hook_event_name : null;
  if (!sessionId || !sessionIdPattern.test(sessionId) || !eventName) return null;
  const policy = loadPolicy();
  const capsule = readCapsule(sessionId) ?? emptyCapsule(sessionId);
  const input = payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : {};
  const toolName = typeof payload.tool_name === 'string' ? payload.tool_name : null;
  const projectDir = cleanText(payload.project_dir ?? payload.cwd, 500) ?? (process.env.DEVIN_PROJECT_DIR || null) ?? capsule.projectDir;
  if (projectDir) capsule.projectDir = projectDir;
  let output = null;

  if (eventName === 'UserPromptSubmit' && !capsule.pinnedMission && !capsule.mission && typeof payload.prompt === 'string') {
    capsule.mission = cleanText(redactSecrets(payload.prompt), 1200);
  }

  if (eventName === 'PreToolUse') {
    const shield = evaluateSafetyShield(toolName, input, { mode: policy.safetyShield, projectDir });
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
      });
      output = shield.action === 'block'
        ? { decision: 'block', reason: shield.reason }
        : contextOutput(eventName, `${shield.reason}. Proceed only if the user explicitly intended this exact operation.`);
    }
  }

  if (eventName === 'PostToolUse') {
    const trace = traceEntry(payload);
    const response = payload.tool_response && typeof payload.tool_response === 'object' ? payload.tool_response : {};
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
    const doomLoop = toolDoomLoop.triggered ? toolDoomLoop : verbatimDoomLoop;
    capsule.doomLoop = doomLoop.triggered ? { active: true, kind: doomLoop.kind, detail: doomLoop.detail } : { active: false, kind: null, detail: null };
    if (doomLoop.triggered) output = contextOutput(eventName, doomIntervention(doomLoop, policy.doomLoop));
  }

  if (eventName === 'PreCompact') {
    capsule.contextPct = extractContextPct(payload);
    capsule.git = captureGitSnapshot(capsule.projectDir) ?? capsule.git;
  }

  if (eventName === 'PostCompaction') {
    capsule.compactionCount += 1;
    capsule.git = captureGitSnapshot(capsule.projectDir) ?? capsule.git;
    if (policy.continuityCapsule) output = contextOutput(eventName, formatContinuityContext(capsule, 'PostCompaction', typeof payload.summary === 'string' ? redactSecrets(payload.summary) : null));
  }

  if (eventName === 'SessionStart') {
    capsule.git = captureGitSnapshot(capsule.projectDir) ?? capsule.git;
    if (policy.continuityCapsule && payload.source === 'resume' && (capsule.mission || capsule.touchedFiles.length || capsule.decisions.length || capsule.doNotTouch.length || (capsule.git?.dirtyCount ?? 0) > 0)) output = contextOutput(eventName, formatContinuityContext(capsule, 'SessionStart'));
  }

  if (eventName === 'Stop') {
    const assistantHash = repetitionHash(payload.last_assistant_message ?? payload.assistant_message ?? payload.lastAssistantMessage, 60);
    let verbatimStop = { triggered: false, kind: null, detail: null, count: 0 };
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
    const cwd = capsule.projectDir ?? (process.env.DEVIN_PROJECT_DIR || null);
    const rule = cwd ? findMatchingFinishGate(policy, sessionId, cwd) : null;
    if (rule && cwd) {
      const finishGate = evaluateFinishGate(capsule, rule, { cwd });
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

  writeCapsule(capsule);
  recordHookPayload(payload, {
    pid: sessionLockPid(sessionId),
    projectDir,
    statusPatch: {
      doomLoop: capsule.doomLoop,
      gateStatus: gateStatusFor(capsule),
      shieldBlocks: capsule.shieldBlocks,
    },
  });
  return output;
}

function sessionLockPid(sessionId) {
  try {
    const path = join(homedir(), '.local', 'share', 'devin', 'cli', 'session_locks', `${sessionId}.lock`);
    if (!existsSync(path)) return null;
    const pid = Number(readFileSync(path, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

let inputText = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { inputText += chunk; });
process.stdin.on('end', () => {
  try {
    const payload = JSON.parse(inputText || '{}');
    if (payload && typeof payload === 'object') {
      const output = processHookEvent(payload);
      if (output) process.stdout.write(JSON.stringify(output) + '\n');
    }
  } catch {
  }
});
