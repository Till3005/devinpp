#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const sessionIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function cleanText(value, maxChars) {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, maxChars) : null;
}

function redactSecrets(text) {
  return text
    .replace(/((?:x-api-key|authorization)\s*:\s*)(Bearer\s+)?\S+/gi, (_match, prefix, bearer) => `${prefix}${bearer ? 'Bearer ' : ''}[redacted]`)
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/(--(?:token|api-key|apikey|secret|password|passwd|auth)\s+)\S+/gi, '$1[redacted]')
    .replace(/([A-Za-z0-9_.-]*(?:key|token|secret|password|passwd|auth)[A-Za-z0-9_.-]*=)\S+/gi, '$1[redacted]');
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

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  try {
    const payload = JSON.parse(input || '{}');
    if (payload && typeof payload === 'object') recordHookPayload(payload, { pid: sessionLockPid(payload.session_id), projectDir: process.env.DEVIN_PROJECT_DIR || null });
  } catch {
  }
});
