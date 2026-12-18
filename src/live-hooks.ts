import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

export type LiveHookState =
  | 'starting'
  | 'working'
  | 'waiting_question'
  | 'waiting_permission'
  | 'waiting_input'
  | 'stale'
  | 'ended';

export interface LiveHookStatus {
  sessionId: string;
  state: LiveHookState;
  rawState: LiveHookState;
  event: string;
  toolName: string | null;
  toolSummary: string | null;
  promptId: string | null;
  projectDir: string | null;
  pid: number | null;
  ts: number;
  updatedAt: string;
  stale: boolean;
  ageSec: number;
  doomLoop?: { active: boolean; kind: string | null; detail: string | null } | null;
  gateStatus?: { status: string; command: string | null; loops: number; updatedAt: string | null } | null;
  shieldBlocks?: number;
}

const liveStates = new Set<LiveHookState>(['starting', 'working', 'waiting_question', 'waiting_permission', 'waiting_input', 'stale', 'ended']);
const sessionIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function liveStatusDir(): string {
  return process.env.DEVINPP_LIVE_STATUS_DIR ?? join(homedir(), '.config', 'devinpp', 'live-status');
}

function cleanText(value: unknown, maxChars: number) {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, maxChars) : null;
}

export function redactHookSecrets(text: string) {
  return text
    .replace(/((?:x-api-key|authorization)\s*:\s*)(Bearer\s+)?\S+/gi, (_match: string, prefix: string, bearer: string | undefined) => `${prefix}${bearer ? 'Bearer ' : ''}[redacted]`)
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

function toolSummary(toolName: string | null, input: Record<string, unknown>, question = false) {
  if (question) {
    const questions = Array.isArray(input.questions) ? input.questions : [];
    const first = questions[0] && typeof questions[0] === 'object' ? questions[0] as Record<string, unknown> : {};
    return cleanText(first.question ?? first.header ?? input.question, 140);
  }
  if (!toolName) return null;
  if (['read', 'edit', 'write'].includes(toolName)) {
    const path = cleanText(input.file_path ?? input.path, 300);
    return path ? cleanText(basename(path), 100) : null;
  }
  if (toolName === 'exec') {
    const command = typeof input.command === 'string' ? redactHookSecrets(input.command).slice(0, 100) : null;
    return cleanText(command, 100);
  }
  if (toolName === 'grep' || toolName === 'glob') return cleanText(input.pattern, 100);
  if (toolName === 'run_subagent') return cleanText(input.title ?? input.profile, 100);
  return null;
}

export function mapHookEventToState(payload: Record<string, unknown>): { state: LiveHookState; event: string; toolName: string | null; toolSummary: string | null } | null {
  const event = typeof payload.hook_event_name === 'string' ? payload.hook_event_name : null;
  if (!event) return null;
  const toolName = typeof payload.tool_name === 'string' ? payload.tool_name : null;
  const input = payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input as Record<string, unknown> : {};
  if (event === 'SessionStart') return { state: 'starting', event, toolName: null, toolSummary: null };
  if (event === 'UserPromptSubmit') return { state: 'working', event, toolName: null, toolSummary: null };
  if (event === 'PreCompact') {
    const rawPct = (payload as any).context_usage_percent ?? (payload as any).context_pct ?? (payload as any).contextPct ?? (payload as any).context_percent ?? (payload as any).contextPercent ?? (payload as any).context?.percent ?? (payload as any).context?.pct ?? (payload as any).context_usage?.pct ?? (payload as any).contextUsage?.pct;
    let pct = Number(rawPct);
    if (!Number.isFinite(pct)) {
      const used = Number((payload as any).context_tokens ?? (payload as any).context_usage?.used ?? (payload as any).contextUsage?.used ?? (payload as any).context?.used);
      const size = Number((payload as any).context_window_size ?? (payload as any).context_usage?.size ?? (payload as any).contextUsage?.size ?? (payload as any).context?.size);
      if (Number.isFinite(used) && Number.isFinite(size) && size > 0) pct = used / size;
    }
    return { state: 'working', event, toolName: 'compact', toolSummary: Number.isFinite(pct) ? `${Math.round(pct <= 1 ? pct * 100 : pct)}% context` : 'compacting' };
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

export function recordHookPayload(payload: Record<string, unknown>, opts: { dir?: string; nowMs?: number; pid?: number | null; projectDir?: string | null; compactionLogPath?: string; statusPatch?: Partial<LiveHookStatus> } = {}): LiveHookStatus | null {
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
  const status: LiveHookStatus = {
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
  const dir = opts.dir ?? liveStatusDir();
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

function validStatus(raw: any): LiveHookStatus | null {
  if (!raw || typeof raw !== 'object') return null;
  const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId : null;
  const state = liveStates.has(raw.state) ? raw.state as LiveHookState : null;
  const ts = Number(raw.ts);
  if (!sessionId || !sessionIdPattern.test(sessionId) || !state || !Number.isFinite(ts)) return null;
  return {
    sessionId,
    state,
    rawState: liveStates.has(raw.rawState) ? raw.rawState : state,
    event: typeof raw.event === 'string' ? raw.event : '',
    toolName: typeof raw.toolName === 'string' ? raw.toolName : null,
    toolSummary: typeof raw.toolSummary === 'string' ? raw.toolSummary : null,
    promptId: typeof raw.promptId === 'string' ? raw.promptId : null,
    projectDir: typeof raw.projectDir === 'string' ? raw.projectDir : null,
    pid: Number.isInteger(raw.pid) && raw.pid > 0 ? raw.pid : null,
    ts,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    stale: raw.stale === true,
    ageSec: 0,
    doomLoop: raw.doomLoop && typeof raw.doomLoop === 'object' ? { active: raw.doomLoop.active === true, kind: typeof raw.doomLoop.kind === 'string' ? raw.doomLoop.kind : null, detail: typeof raw.doomLoop.detail === 'string' ? raw.doomLoop.detail : null } : null,
    gateStatus: raw.gateStatus && typeof raw.gateStatus === 'object' ? { status: typeof raw.gateStatus.status === 'string' ? raw.gateStatus.status : 'unknown', command: typeof raw.gateStatus.command === 'string' ? raw.gateStatus.command : null, loops: Number(raw.gateStatus.loops) || 0, updatedAt: typeof raw.gateStatus.updatedAt === 'string' ? raw.gateStatus.updatedAt : null } : null,
    shieldBlocks: Number.isFinite(Number(raw.shieldBlocks)) ? Number(raw.shieldBlocks) : undefined,
  };
}

export function readLiveHookStatuses(opts: { dir?: string; nowSec?: number; isPidAlive?: (pid: number) => boolean } = {}): Map<string, LiveHookStatus> {
  const dir = opts.dir ?? liveStatusDir();
  const out = new Map<string, LiveHookStatus>();
  if (!existsSync(dir)) return out;
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const isPidAlive = opts.isPidAlive ?? ((pid: number) => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  });
  let files: string[] = [];
  try { files = readdirSync(dir).filter((file) => file.endsWith('.json')); } catch { return out; }
  for (const file of files) {
    const path = join(dir, file);
    let status: LiveHookStatus | null = null;
    try { status = validStatus(JSON.parse(readFileSync(path, 'utf8'))); } catch {
    }
    if (!status) continue;
    const ageSec = Math.max(0, nowSec - status.ts);
    status.ageSec = ageSec;
    if (ageSec > 86400) {
      try { unlinkSync(path); } catch {
      }
      continue;
    }
    if (status.pid && !isPidAlive(status.pid)) continue;
    if (status.state === 'ended') continue;
    if (status.state === 'starting' && ageSec > 300) continue;
    if (['waiting_question', 'waiting_permission', 'waiting_input'].includes(status.state) && ageSec > 3600) continue;
    if (status.state === 'working') {
      if (ageSec > 7200) continue;
      if (ageSec > 600) {
        status.state = 'stale';
        status.stale = true;
      }
    }
    out.set(status.sessionId, status);
  }
  return out;
}
