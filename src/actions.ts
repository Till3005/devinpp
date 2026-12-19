import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { AcpClient, type AcpAgentType } from './acp-client.ts';
import { loadFeatures } from './features.ts';
import { sortRescueQueue } from './priority.ts';
import { loadPedPolicy } from './ped-policy.ts';
import { clearSessionUnread } from './unread.ts';

const CLIENT_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version as string;

export interface QueueItem {
  id: string;
  sessionId: string;
  text: string;
  state: 'pending' | 'sent' | 'failed' | 'cancelled';
  createdAt: string;
  sentAt?: string;
  failedAt?: string;
  cancelledAt?: string;
  promptStartedAt?: string;
  error?: string;
  dueAt?: string;
  priority?: number;
  reason?: string;
  mode?: 'rescue' | 'chain';
  stepIndex?: number;
  attempts?: number;
  proof?: {
    stopReason?: string;
    outputTokens?: number;
    totalTokens?: number;
    model?: string;
    speed?: string;
  };
}

export function readQueue(path: string): QueueItem[] {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return []; }
}

function writeQueueUnlocked(path: string, items: QueueItem[]) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(items, null, 2) + '\n');
  renameSync(tmp, path);
}

function acquireQueueLock(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const lockPath = `${path}.lock`;
  const token = `${process.pid}-${Date.now()}-${Math.random()}`;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      const fd = openSync(lockPath, 'wx');
      writeSync(fd, token);
      closeSync(fd);
      return () => {
        try {
          if (readFileSync(lockPath, 'utf8') === token) unlinkSync(lockPath);
        } catch {
        }
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > 10_000) unlinkSync(lockPath);
      } catch {
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  throw new Error(`timed out waiting for queue lock: ${lockPath}`);
}

function withQueueLock<T>(path: string, fn: () => T): T {
  const release = acquireQueueLock(path);
  try {
    return fn();
  } finally {
    release();
  }
}

export function writeQueue(path: string, items: QueueItem[]) {
  withQueueLock(path, () => writeQueueUnlocked(path, items));
}

export function updateQueueItem(path: string, id: string, patch: Partial<QueueItem>) {
  return withQueueLock(path, () => {
    const items = readQueue(path);
    const item = items.find((q) => q.id === id);
    if (!item) return undefined;
    Object.assign(item, patch);
    writeQueueUnlocked(path, items);
    return item;
  });
}

export function cancelQueueItems(path: string, selector: { id?: string; sessionId?: string; all?: boolean }): QueueItem[] {
  return withQueueLock(path, () => {
    const items = readQueue(path);
    const cancelledAt = new Date().toISOString();
    const cancelled: QueueItem[] = [];
    for (const item of items) {
      if (item.state !== 'pending' || item.promptStartedAt) continue;
      const matches = selector.all === true || (selector.id != null && item.id === selector.id) || (selector.sessionId != null && item.sessionId === selector.sessionId);
      if (!matches) continue;
      item.state = 'cancelled';
      item.cancelledAt = cancelledAt;
      cancelled.push(item);
    }
    if (cancelled.length) writeQueueUnlocked(path, items);
    return cancelled;
  });
}

export function cancelledItemBlocksAutoRescue(item: QueueItem | undefined, lastActivityAtSec: number | undefined): boolean {
  if (!item || item.state !== 'cancelled') return false;
  const cancelledMs = Date.parse(item.cancelledAt ?? item.createdAt);
  if (!Number.isFinite(cancelledMs)) return true;
  const activityMs = (lastActivityAtSec ?? 0) * 1000;
  return !activityMs || activityMs <= cancelledMs;
}

export function addQueueItem(path: string, sessionId: string, text: string, dueAt?: string, priority?: number, reason?: string): QueueItem {
  return withQueueLock(path, () => {
    const items = readQueue(path);
    const existing = items.find((q) => q.sessionId === sessionId && q.text === text && q.state === 'pending');
    if (existing) {
      let changed = false;
      if (dueAt && (!existing.dueAt || Date.parse(dueAt) > Date.parse(existing.dueAt))) {
        existing.dueAt = dueAt;
        changed = true;
      }
      if (priority != null && priority !== existing.priority) {
        existing.priority = priority;
        changed = true;
      }
      if (changed) writeQueueUnlocked(path, items);
      return existing;
    }
    const item: QueueItem = { id: `q-${Date.now()}-${randomBytes(3).toString('hex')}`, sessionId, text, state: 'pending', createdAt: new Date().toISOString(), ...(dueAt ? { dueAt } : {}), ...(priority != null ? { priority } : {}), ...(reason ? { reason } : {}) };
    items.push(item);
    writeQueueUnlocked(path, items);
    return item;
  });
}

export function addChainStep(path: string, sessionId: string, text: string, opts: { priority?: number; reason?: string } = {}): QueueItem {
  return withQueueLock(path, () => {
    const items = readQueue(path);
    const existing = items.find((q) => q.mode === 'chain' && q.sessionId === sessionId && q.text === text && q.state === 'pending');
    if (existing) return existing;
    const stepIndex = Math.max(0, ...items.filter((q) => q.mode === 'chain' && q.sessionId === sessionId).map((q) => q.stepIndex ?? 0)) + 1;
    const item: QueueItem = {
      id: `q-${Date.now()}-${randomBytes(3).toString('hex')}`,
      sessionId,
      text,
      state: 'pending',
      createdAt: new Date().toISOString(),
      mode: 'chain',
      stepIndex,
      ...(opts.priority != null ? { priority: opts.priority } : {}),
      ...(opts.reason ? { reason: opts.reason } : {}),
    };
    items.push(item);
    writeQueueUnlocked(path, items);
    return item;
  });
}

export function nextDispatchableChainItem(items: QueueItem[], sessionId?: string, nowMs = Date.now()): QueueItem | undefined {
  const relevant = items.filter((item) => item.mode === 'chain' && (!sessionId || item.sessionId === sessionId));
  const candidates = relevant.filter((item) => item.state === 'pending' && queueItemDue(item, nowMs));
  candidates.sort((a, b) => (a.stepIndex ?? 0) - (b.stepIndex ?? 0) || a.createdAt.localeCompare(b.createdAt));
  return candidates.find((item) => !relevant.some((earlier) => earlier.sessionId === item.sessionId && (earlier.stepIndex ?? 0) < (item.stepIndex ?? 0) && (earlier.state === 'failed' || earlier.state === 'pending')));
}

export function queueItemDue(item: QueueItem, nowMs = Date.now()) {
  return !item.dueAt || Date.parse(item.dueAt) <= nowMs;
}

export function nextDispatchableQueueItem(items: QueueItem[], nowMs = Date.now()) {
  return sortRescueQueue(items.filter((item) => item.mode !== 'chain' && item.state === 'pending' && queueItemDue(item, nowMs)))[0];
}

export function recoveryPrompt(reason: string) {
  return `Continue the previous task from the current workspace state. Before doing anything, inspect what is already complete and do not redo finished work. The previous interruption was: ${reason}. If the task is already complete, report completion instead of repeating it.`;
}

export function assertPromptCompleted(res: any, label = 'prompt') {
  if (res?.stopReason !== 'end_turn') throw new Error(`${label} did not complete cleanly: stopReason=${res?.stopReason ?? 'missing'}`);
  if (!(Number(res?.usage?.outputTokens) > 0)) throw new Error(`${label} completed without observable output tokens`);
  return res;
}

export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function localApiKey(): string | null {
  try {
    const text = readFileSync(join(homedir(), '.local/share/devin/credentials.toml'), 'utf8');
    return text.match(/^windsurf_api_key\s*=\s*["']?([^"'\n]+)/m)?.[1] ?? null;
  } catch {
    return null;
  }
}


const HIGH_RISK_PERMISSION_PATTERN = /(rm\s+-[rf]|\bsudo\b|\bsu\b|npm\s+install|pnpm\s+add|yarn\s+add|pip\s+install|brew\s+install|git\s+(push|commit|reset|clean|checkout\s+--|restore)|curl[^\n]*\|[^\n]*(sh|bash)|wget[^\n]*\|[^\n]*(sh|bash)|\.env|credentials|secret|private[_-]?key|keychain|kubectl\s+delete|terraform\s+(apply|destroy)|aws\s+|gcloud\s+|az\s+)/i;

function permissionOptionId(options: any[], wanted: 'allow' | 'reject') {
  const option = options.find((o) => {
    const text = `${o?.optionId ?? ''} ${o?.id ?? ''} ${o?.kind ?? ''} ${o?.name ?? ''}`.toLowerCase();
    return wanted === 'allow' ? text.includes('allow_once') || (text.includes('allow') && text.includes('once')) : text.includes('reject_once') || (text.includes('reject') && text.includes('once'));
  });
  return option?.optionId ?? option?.id ?? null;
}

export function isHighRiskPermission(params: any): boolean {
  return HIGH_RISK_PERMISSION_PATTERN.test(JSON.stringify(params?.toolCall ?? params ?? {}));
}

export function unattendedPermissionOutcome(params: any) {
  const options = Array.isArray(params?.options) ? params.options : [];
  const allow = permissionOptionId(options, 'allow');
  const reject = permissionOptionId(options, 'reject');
  const evidence = JSON.stringify({ title: params?.title, toolCall: params?.toolCall, options: params?.options }).slice(0, 1000);
  if (!allow) return { outcome: { outcome: 'cancelled' }, _devinppEvidence: evidence };
  if (isHighRiskPermission(params)) {
    return reject
      ? { outcome: { outcome: 'selected', optionId: reject }, _devinppEvidence: evidence }
      : { outcome: { outcome: 'cancelled' }, _devinppEvidence: evidence };
  }
  return { outcome: { outcome: 'selected', optionId: allow }, _devinppEvidence: evidence };
}


function localSessionWorkingDirectory(sessionId: string) {
  const dbPath = join(homedir(), '.local/share/devin/cli/sessions.db');
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const row = db.prepare('SELECT working_directory FROM sessions WHERE id = ?').get(sessionId) as { working_directory?: string } | undefined;
      return row?.working_directory || null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export async function interruptActiveTurn(sessionId: string, opts: { bin?: string; auth?: string; cwd?: string } = {}) {
  if (!loadFeatures().officialDaemon) {
    throw new Error('active-turn interrupt requires official daemon mode; run devinpp setup and enable the Devin daemon first');
  }
  const client = await connectAuthed(opts);
  try {
    const cwd = opts.cwd ?? localSessionWorkingDirectory(sessionId) ?? process.cwd();
    await withTimeout(client.sessionLoad(sessionId, cwd, []), 10_000, 'session/load before cancel timed out');
    client.cancel(sessionId);
    await withTimeout(client.flush(), 5_000, 'session/cancel write timed out');
    await withTimeout(client.sessionList(), 5_000, 'session/cancel processing timed out');
    return { sessionId, sent: true };
  } finally {
    client.dispose();
  }
}

export interface ConnectAuthedOptions {
  bin?: string;
  auth?: string;
  agentType?: AcpAgentType;
  model?: string;
  refusalFallback?: string[];
  onEvent?: (method: string, params: any) => void;
  onMessage?: (message: any) => void;
  advertiseElicitation?: boolean;
  onElicitation?: (params: any) => Promise<any>;
  onPermission?: (params: any) => Promise<any>;
}

export async function connectAuthed(opts: ConnectAuthedOptions = {}) {
  const client = new AcpClient({
    bin: opts.bin,
    onNotification: opts.onEvent,
    onMessage: opts.onMessage,
    onServerRequest: async (req) => {
      if (req.method === 'elicitation/create') {
        if (opts.onElicitation) return await opts.onElicitation(req.params);
        return undefined;
      }
      if (req.method !== 'session/request_permission') return undefined;
      if (opts.onPermission) return await opts.onPermission(req.params);
      if (!loadFeatures().autoApproveSafeTools) return { outcome: { outcome: 'cancelled' } };
      const decision = unattendedPermissionOutcome(req.params);
      opts.onEvent?.('_cognition.ai/permission_request', { sessionId: req.params?.sessionId, decision: decision.outcome, evidence: decision._devinppEvidence });
      const { _devinppEvidence, ...result } = decision;
      return result;
    },
  }).connect(opts.bin, {
    agentType: opts.agentType,
    model: opts.model,
    refusalFallback: opts.refusalFallback ?? loadPedPolicy().refusalFallback,
  });
  const apiKey = localApiKey();
  const capabilities = {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
    ...(opts.advertiseElicitation ? { elicitation: { form: {} } } : {}),
  };
  try {
    await withTimeout(
      client.initialize({ name: 'devinpp', version: CLIENT_VERSION }, capabilities),
      10_000,
      'ACP initialize timed out; check the bundled devin binary',
    );
    await withTimeout(
      client.authenticate(opts.auth ?? 'devin-browser', apiKey ? { api_key: apiKey } : undefined),
      10_000,
      'ACP authenticate timed out; run devin auth login first or finish browser login',
    );
    return client;
  } catch (e) {
    client.dispose();
    throw e;
  }
}

export async function loadSessionTakingOwnership(
  client: Pick<AcpClient, 'sessionLoad' | 'closeSession'>,
  sessionId: string,
  sessionCwd: string,
  opts: { force?: boolean; log?: (message: string) => void } = {},
) {
  if (opts.force) {
    await withTimeout(client.closeSession(sessionId, { force: true }), 10_000, 'session/close timed out').catch(() => null);
  }
  try {
    return await withTimeout(client.sessionLoad(sessionId, sessionCwd, []), 20_000, 'session/load timed out');
  } catch (e) {
    if (opts.force || !(e instanceof Error && e.message.includes('already open in another process'))) throw e;
    await withTimeout(client.closeSession(sessionId, { force: true }), 10_000, 'session/close timed out').catch(() => null);
    opts.log?.(`took ownership of ${sessionId} from another process for rescue dispatch`);
    return await withTimeout(client.sessionLoad(sessionId, sessionCwd, []), 20_000, 'session/load timed out');
  }
}

export async function releaseSessionOwnership(client: AcpClient, sessionId: string | null) {
  try {
    if (sessionId && !client.closed) {
      await withTimeout(client.closeSession(sessionId), 5000, 'session/close timed out').catch(() => null);
    }
  } finally {
    client.dispose();
  }
}


export async function renameLocalSession(
  sessionId: string,
  title: string,
  opts: { client?: Pick<AcpClient, 'renameSession' | 'dispose'> } = {},
): Promise<{ ok: true; sessionId: string; title: string }> {
  const cleanTitle = String(title ?? '').trim();
  if (!cleanTitle) throw new Error('title must not be empty');
  if (cleanTitle.length > 160) throw new Error('title must be at most 160 characters');
  const client = opts.client ?? await connectAuthed();
  const ownsClient = !opts.client;
  try {
    await client.renameSession(sessionId, cleanTitle);
    return { ok: true, sessionId, title: cleanTitle };
  } finally {
    if (ownsClient) client.dispose();
  }
}

export async function deleteLocalSession(
  sessionId: string,
  opts: { client?: Pick<AcpClient, 'deleteSession' | 'dispose'>; unreadPath?: string } = {},
): Promise<{ ok: true; sessionId: string }> {
  const client = opts.client ?? await connectAuthed();
  const ownsClient = !opts.client;
  try {
    await client.deleteSession(sessionId);
    clearSessionUnread(sessionId, opts.unreadPath);
    return { ok: true, sessionId };
  } finally {
    if (ownsClient) client.dispose();
  }
}
