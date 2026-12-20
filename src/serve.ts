import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { appendFileSync, readFileSync, writeFileSync, unlinkSync, existsSync, readdirSync, openSync, closeSync, mkdirSync, statSync, renameSync } from 'node:fs';
import { spawn, execFile, execFileSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { release as osRelease } from 'node:os';
import { addChainStep, addQueueItem, assertPromptCompleted, cancelQueueItems, cancelledItemBlocksAutoRescue, connectAuthed, deleteLocalSession, nextDispatchableChainItem, nextDispatchableQueueItem, interruptActiveTurn, readQueue, recoveryPrompt, renameLocalSession, updateQueueItem, withTimeout, writeQueue } from './actions.ts';
import { appendEvent, readEvents, summarizeData, type LedgerComputedSummary } from './ledger.ts';
import { CdpInjector } from './injector.ts';
import { applyPolicy, loadPolicy, savePolicy, type PolicyMode } from './policy.ts';
import { devinBinary, installedPluginIds, pluginCatalog, runDevinPlugins } from './plugins.ts';
import { officialCapabilitiesAsync } from './official.ts';
import { loadFeatures, saveFeatures } from './features.ts';
import { assessBurnPressure, assessLocalSession } from './session-state.ts';
import { readLiveHookStatuses, liveStatusDir } from './live-hooks.ts';
import { aggregateUsageEvents, aggregateUsageEventsByModel, aggregateUsageStopsByModel, mergeDailyUsage } from './usage.ts';
import type { BurnWindowMetrics, PassiveMetrics } from './passive-metrics.ts';
import { MiddlewareHost } from './middleware.ts';
import { compactStatePath, readCompactState } from './context-guard.ts';
import { lifecycleNotificationCandidates, notificationStatePath, notifyOnce, readWebhookConfig, redactWebhookUrl, saveWebhookConfig, sendWebhookNotification } from './notify.ts';
import { decorateProbeState, probeBackoffAt, probeSessionIds, readProbeState, recordDesktopRateLimit, runRateLimitProbeExclusive } from './probe.ts';
import { DatabaseSync } from 'node:sqlite';
import { serviceStatus, serviceStatusAsync, installService, portOwners, portSquatterKind } from './service.ts';
import { assessRuntimeHealth, type RuntimeHealthReport } from './runtime-health.ts';
import { AutoTakeoverController, createWakeDetector } from './auto-takeover.ts';
import { activateDesktop, isCdpUp, launchOrMountDesktop } from './desktop.ts';
import { buildProofs } from './proofs.ts';
import { readCliBridgeSnapshot, warmCliBridgeSnapshot, peekCliBridgeSnapshot, launchSandboxedCliSession, updateDevinConfig, toggleMcpServer, addMcpServer, removeMcpServer, controlDevinDaemon, runPluginsOp, startCloudForward, stopCloudForward, stopAllCloudForwards } from './cli-bridge.ts';
import { listPromptPresets, upsertPromptPreset, deletePromptPreset, expandPromptPreset, resetPromptPreset } from './prompt-presets.ts';
import { listTasks, createTask, updateTask, deleteTask, formatTaskPrompt } from './task-board.ts';
import { readSessionPriorities, sessionPriority, setSessionPriority } from './priority.ts';
import { checkForUpdate } from './update.ts';
import { resolveRepoIdentity } from './local-sessions.ts';
import { CACHE_KEEPALIVE_PROMPT, CACHE_KEEPALIVE_TTL_SEC, cacheKeepaliveDue, readCacheKeepaliveState, writeCacheKeepaliveState } from './cache-keeper.ts';
import { addBookmark, readBookmarks, removeBookmark } from './bookmarks.ts';
import { analyzeCloudUsageHistory } from './cloud-usage.ts';
import { fetchOfficialCloudSnapshot } from './cloud-official.ts';
import { findModelCatalogEntry, officialModelFree, readModelCatalog, readModelCatalogAsync } from './model-catalog.ts';
import { readSessionTranscript, searchSessions } from './history.ts';
import { renderTranscriptMarkdown, renderUsageCsv, renderUsageMarkdown } from './export.ts';
import { discoverWorkspaces, validateWorkspacePath } from './workspaces.ts';
import { InteractionBroker } from './interaction.ts';
import { TurnRunner } from './turn-runner.ts';
import { releaseSessionOwnership } from './actions.ts';
import { discoverPrivateInterfaces, isAllowedBindAddress, loadRemoteConfig, RemoteBridgeStore, requiredRemoteScope, resolveBindAddress, saveRemoteConfig, type RemoteBridgeConfig } from './remote-bridge.ts';
import { loadPedPolicy, removeFinishGate, savePedPolicy, upsertFinishGate } from './ped-policy.ts';
import { buildFreshHandoffPrompt, listCapsules, readCapsule, readShieldAudit, updateCapsuleMission } from './ped-runtime.ts';
import { buildFixPromptFromReview, listReviewReports, readReviewReport, ReviewEngine } from './review-engine.ts';
import { WorktreeFleet } from './worktree-fleet.ts';
import { cleanSafeArtifacts, devinShareRoot, findSessionPlans, listMemoryVault, listPlanVault, readMemoryVaultFile, readPlanVaultFile } from './hygiene.ts';
import { getProcessSnapshot, processEntryForPid, type ProcessSnapshot } from './process-table.ts';
import { cachedDbTask, peekDbTask, terminateDbWorker } from './db-tasks.ts';
import { auditDesktopHealth, auditDevinProcessesCached, auditDevinSkills, cleanBrokenSkillSymlinks } from './diagnostics.ts';
import { clearSessionUnread, readUnreadMap, setSessionUnread } from './unread.ts';
import { devinppDataDir } from './state-paths.ts';
import { DiagnosticsLog, normalizeDiagnosticsClientEvent, tailDiagnosticsEntries } from './diagnostics-log.ts';
import { isPlainJsonObject, readJsonForUpdate, writeJsonAtomic } from './json-store.ts';

const srcDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(srcDir);
const packageVersion = (() => {
  try { return JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version ?? 'unknown'; } catch { return 'unknown'; }
})();
const ledgerDir = process.env.DEVINPP_LEDGER_DIR ?? (process.env.DEVINPP_DATA_DIR ? join(devinppDataDir(), 'ledger') : join(repoRoot, '.devinpp'));
const diagnosticsLog = new DiagnosticsLog(ledgerDir);
function diagEvent(event: string, detail: Record<string, unknown> = {}) {
  diagnosticsLog.write('daemon', event, detail);
}
function diagError(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}
const uiHtml = readFileSync(join(srcDir, 'ui', 'index.html'), 'utf8');
const trayHtml = readFileSync(join(srcDir, 'ui', 'tray.html'), 'utf8');

const watchers = new Map<string, ChildProcess>();
const dispatches = new Map<string, ChildProcess>();
function cloudSnapshotPath() { return join(ledgerDir, 'cloud-snapshot.json'); }
function readCloudSnapshot() {
  try { return JSON.parse(readFileSync(cloudSnapshotPath(), 'utf8')); } catch { return null; }
}
function writeCloudSnapshot(snapshot: any) {
  const path = cloudSnapshotPath();
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(snapshot));
  renameSync(tmp, path);
}
let cloudSnapshot: any = readCloudSnapshot();
let officialCloudStatus: { lastAt?: string; lastError?: string; orgId?: string } = {};
let activeInjector: CdpInjector | null = null;
let interactionBroker: InteractionBroker | null = null;
let turnRunner: TurnRunner | null = null;
let reviewEngine: ReviewEngine | null = null;
let worktreeFleet: WorktreeFleet | null = null;
const sseClients = new Set<ServerResponse>();
const uiRegistryFile = join(devinppDataDir(), 'ui-registry.json');
function readUiRegistry() {
  return readJsonForUpdate(uiRegistryFile, { statusItems: [], panels: [], pages: [], sessionActions: [] } as Record<string, unknown[]>, isPlainJsonObject);
}
function cleanText(value: unknown, max = 500) { return typeof value === 'string' ? value.slice(0, max) : ''; }
async function readJsonBody(req: IncomingMessage, maxBytes = 64 * 1024): Promise<any> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += part.byteLength;
    if (totalBytes > maxBytes) {
      const error = new Error('request body too large');
      (error as any).statusCode = 413;
      throw error;
    }
    chunks.push(part);
  }
  const text = Buffer.concat(chunks, totalBytes).toString('utf8');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    const error = new Error('invalid JSON body');
    (error as any).statusCode = 400;
    throw error;
  }
}
function mergeMiddlewareUi(middleware: MiddlewareHost) {
  const registry = { statusItems: [], panels: [], pages: [], sessionActions: [], ...readUiRegistry() } as any;
  for (const mw of middleware.list()) {
    if (!mw.enabled || mw.error || !mw.ui) continue;
    for (const kind of ['statusItems', 'panels', 'pages', 'sessionActions'] as const) {
      for (const item of (mw.ui[kind] ?? []) as any[]) {
        const id = cleanText(item?.id, 80);
        if (!id) continue;
        const base = { ...item, id: `mw:${mw.id}:${id}`, sourceMiddleware: mw.id };
        registry[kind] = registry[kind].filter((old: any) => old.id !== base.id).concat(base);
      }
    }
  }
  return registry;
}
function upsertUiItem(kind: 'statusItems' | 'panels' | 'pages' | 'sessionActions', input: any) {
  const registry = { statusItems: [], panels: [], pages: [], sessionActions: [], ...readUiRegistry() } as any;
  const item: any = { id: cleanText(input?.id, 80) };
  if (!item.id) throw new Error('ui item id required');
  if (kind === 'statusItems') Object.assign(item, { text: cleanText(input?.text, 160), title: cleanText(input?.title, 240) });
  else if (kind === 'sessionActions') {
    const rawAction = typeof input?.action === 'object' && input.action ? input.action : {};
    const type = ['watch', 'unwatch', 'queue', 'priority', 'open'].includes(rawAction.type) ? rawAction.type : 'open';
    const action: any = { type };
    if (type === 'queue') action.text = cleanText(rawAction.text, 1000);
    if (type === 'priority') action.priority = Math.max(0, Math.min(100, Math.round(Number(rawAction.priority ?? 50) || 50)));
    Object.assign(item, { label: cleanText(input?.label, 80) || cleanText(input?.title, 80), title: cleanText(input?.title, 240), action });
  }
  else Object.assign(item, { title: cleanText(input?.title, 120), lines: Array.isArray(input?.lines) ? input.lines.slice(0, 80).map((line: unknown) => cleanText(line, 500)) : [] });
  registry[kind] = registry[kind].filter((old: any) => old.id !== item.id).concat(item);
  writeJsonAtomic(uiRegistryFile, registry);
  return registry;
}

const cloudActionsFile = join(devinppDataDir(), 'cloud-actions.json');
type CloudAction = { id: string; kind: 'automation-toggle'; automationId: string; enabled: boolean; status: 'pending' | 'done' | 'failed'; result?: unknown; error?: string; createdAt: string; updatedAt: string };
function readCloudActions(): CloudAction[] {
  return readJsonForUpdate(cloudActionsFile, [] as CloudAction[], Array.isArray);
}
function writeCloudActions(actions: CloudAction[]) {
  writeJsonAtomic(cloudActionsFile, actions.slice(-80));
}
function cleanCloudActionResult(input: unknown) {
  if (typeof input !== 'object' || input === null) return undefined;
  const out: Record<string, unknown> = {};
  if ('status' in input && typeof input.status === 'number') out.status = input.status;
  if ('automationId' in input && typeof input.automationId === 'string') out.automationId = input.automationId;
  if ('enabled' in input && typeof input.enabled === 'boolean') out.enabled = input.enabled;
  return Object.keys(out).length ? out : undefined;
}
function completeCloudAction(id: string, status: 'done' | 'failed', result: unknown, error: unknown) {
  const actions = readCloudActions();
  const action = actions.find((a) => a.id === id);
  if (!action) return null;
  action.status = status;
  action.updatedAt = new Date().toISOString();
  const cleanResult = cleanCloudActionResult(result);
  if (cleanResult !== undefined) action.result = cleanResult;
  if (typeof error === 'string') action.error = error.slice(0, 500);
  writeCloudActions(actions);
  return action;
}

function publishSse(event: string, data: unknown) {
  stateCache = null;
  const payload = `event: ${event}\ndata: ${JSON.stringify({ at: new Date().toISOString(), data })}\n\n`;
  for (const client of sseClients) {
    try { client.write(payload); } catch { sseClients.delete(client); }
  }
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));


async function liveAcpLock(id: string, snapshot?: ProcessSnapshot | null): Promise<{ pid: number; ppid: number } | null> {
  const path = join(process.env.HOME ?? '', '.local/share/devin/cli/session_locks', `${id}.lock`);
  if (!existsSync(path)) return null;
  const pid = Number(readFileSync(path, 'utf8').trim());
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const entry = await processEntryForPid(pid, snapshot);
  if (!entry) return null;
  if (!entry.command.includes('devin') || !entry.command.includes('acp')) return null;
  return Number.isInteger(entry.ppid) ? { pid, ppid: entry.ppid } : null;
}

function watchPidPath(id: string) {
  return join(ledgerDir, `${id}.watch.pid`);
}

async function liveWatcherPid(id: string, snapshot?: ProcessSnapshot | null): Promise<number | null> {
  const child = watchers.get(id);
  if (child && child.exitCode === null && child.signalCode === null) return child.pid ?? null;
  const path = watchPidPath(id);
  if (!existsSync(path)) return null;
  const pid = Number(readFileSync(path, 'utf8').trim());
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const entry = await processEntryForPid(pid, snapshot);
  if (entry && entry.command.includes('cli.ts') && entry.command.includes('watch') && entry.command.includes(id)) return pid;
  try { unlinkSync(path); } catch {
  }
  return null;
}

function dispatchPidPath(id: string) {
  return join(ledgerDir, `${id}.dispatch.pid`);
}

async function liveDispatchPid(id: string, snapshot?: ProcessSnapshot | null): Promise<number | null> {
  const child = dispatches.get(id);
  if (child && child.exitCode === null && child.signalCode === null) return child.pid ?? null;
  const path = dispatchPidPath(id);
  if (!existsSync(path)) return null;
  const pid = Number(readFileSync(path, 'utf8').trim());
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const entry = await processEntryForPid(pid, snapshot);
  if (entry && entry.command.includes('cli.ts') && entry.command.includes('queue') && entry.command.includes('dispatch') && entry.command.includes(id)) return pid;
  try { unlinkSync(path); } catch {
  }
  return null;
}

async function anyLiveDispatch(snapshot?: ProcessSnapshot | null) {
  for (const child of dispatches.values()) {
    if (child.exitCode === null && child.signalCode === null) return true;
  }
  try {
    for (const file of readdirSync(ledgerDir).filter((f) => f.endsWith('.dispatch.pid'))) {
      if (await liveDispatchPid(file.replace(/\.dispatch\.pid$/, ''), snapshot)) return true;
    }
  } catch {
  }
  return false;
}

function reusableProbeBackoff() {
  const probe = readProbeState(ledgerDir);
  if ((probe.state === 'limited' || probe.state === 'error') && probe.nextProbeAt && Date.parse(probe.nextProbeAt) > Date.now()) return probe;
  return null;
}

function reusableProbeAvailability() {
  const probe = readProbeState(ledgerDir);
  if (probe.state === 'available' && probe.at && Date.now() - Date.parse(probe.at) < 60_000) return probe;
  return null;
}

// Which local sessions a desktop rate-limit notice should resume. Identity order:
// explicit sessionId > sessionUuid resolved via cloud snapshot title > fallback
// scan of Desktop-held (externally locked) free-model sessions with unfinished work,
// which are exactly the sessions watchers cannot attach to.
export function desktopRateLimitRecoveryTargets(opts: {
  sessionId?: string | null;
  sessionUuid?: string | null;
  cloudSessions?: any[];
  locals?: any[] | null;
  pendingSessionIds?: Set<string>;
  priorities?: Record<string, number>;
  nowSec?: number;
}): string[] {
  const locals = opts.locals;
  const pending = opts.pendingSessionIds ?? new Set<string>();
  const priorities = opts.priorities ?? readSessionPriorities();
  const knownLocal = (id: string) => !locals || locals.some((l) => l?.id === id);
  const eligible = (id: unknown): id is string => typeof id === 'string' && knownLocal(id) && !pending.has(id) && sessionPriority(id, priorities) > 0;
  if (opts.sessionId) return eligible(opts.sessionId) ? [opts.sessionId] : [];
  const uuid = typeof opts.sessionUuid === 'string' ? opts.sessionUuid : '';
  if (uuid && locals) {
    const title = String((opts.cloudSessions ?? []).find((s) => s?.uuid === uuid)?.title ?? '').replace(/\s+/g, ' ').trim();
    if (title) {
      const hits = locals.filter((l) => String(l?.title ?? '').replace(/\s+/g, ' ').trim() === title);
      if (hits.length === 1) return eligible(hits[0].id) ? [hits[0].id] : [];
    }
  }
  if (!locals) return [];
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  return locals
    .filter((l) => l && l.lockOwner === 'external' && l.modelFree === true && ['needs_rescue', 'working', 'possibly_active'].includes(l.assessment?.status))
    .filter((l) => nowSec - Number(l.last_activity_at ?? l.last_node_at ?? 0) < 6 * 3600)
    .sort((a, b) => Number(b.last_activity_at ?? b.last_node_at ?? 0) - Number(a.last_activity_at ?? a.last_node_at ?? 0))
    .map((l) => l.id)
    .filter(eligible);
}

export function queueDesktopRateLimitRecovery(queuePath: string, targets: string[], reason: string, dueAt: string, priorities = readSessionPriorities()) {
  for (const id of targets) {
    addQueueItem(queuePath, id, recoveryPrompt(reason), dueAt, sessionPriority(id, priorities), 'desktop-cooldown');
  }
  return targets.length;
}

async function startQueueDispatch(id: string, queuePath: string) {
  const sessionItems = readQueue(queuePath).filter((q) => q.sessionId === id);
  const pending = sessionItems.filter((q) => q.state === 'pending');
  if (!pending.length) throw new Error('no pending queue item');
  const item = nextDispatchableChainItem(sessionItems, id) ?? nextDispatchableQueueItem(pending);
  if (!item) throw new Error('no dispatchable queue item');
  const running = await liveDispatchPid(id);
  if (running) return { already: true, item, pid: running };
  if (await anyLiveDispatch()) throw new Error('another rescue dispatch is already running');
  const logPath = join(ledgerDir, `${id}.dispatch.log`);
  const logFd = openSync(logPath, 'w');
  const child = spawn(process.execPath, [join(srcDir, 'cli.ts'), 'queue', 'dispatch', id, `--queue=${queuePath}`, `--out=${join(ledgerDir, `${id}.jsonl`)}`, '--yes'], { detached: true, stdio: ['ignore', logFd, logFd] });
  closeSync(logFd);
  if (child.pid) writeFileSync(dispatchPidPath(id), String(child.pid));
  diagEvent('dispatch.spawn', { sessionId: id, childPid: child.pid ?? null, queueItemId: item.id });
  child.on('exit', (code, signal) => {
    diagEvent('dispatch.exit', { sessionId: id, childPid: child.pid ?? null, exitCode: code, signal: signal ?? null });
    dispatches.delete(id);
    try {
      if (Number(readFileSync(dispatchPidPath(id), 'utf8').trim()) === child.pid) unlinkSync(dispatchPidPath(id));
    } catch {
    }
  });
  child.unref();
  dispatches.set(id, child);
  publishSse('change', { kind: 'queue-dispatch' });
  return { already: false, item, pid: child.pid };
}

async function spawnWatcher(id: string, force = false) {
  const running = await liveWatcherPid(id);
  if (running) return { already: true, pid: running };
  const outPath = join(ledgerDir, `${id}.jsonl`);
  const logPath = join(ledgerDir, `${id}.watch.log`);
  const logFd = openSync(logPath, 'w');
  const childArgs = [join(srcDir, 'cli.ts'), 'watch', id, `--cwd=${sessionWorkingDirectory(id)}`, `--out=${outPath}`, `--queue=${join(ledgerDir, 'queue.json')}`, '--auto-rescue'];
  if (force) childArgs.push('--force');
  const child = spawn(process.execPath, childArgs, { detached: true, stdio: ['ignore', logFd, logFd] });
  closeSync(logFd);
  if (child.pid) writeFileSync(watchPidPath(id), String(child.pid));
  diagEvent('watcher.spawn', { sessionId: id, childPid: child.pid ?? null, force });
  child.on('exit', (code, signal) => {
    diagEvent('watcher.exit', { sessionId: id, childPid: child.pid ?? null, exitCode: code, signal: signal ?? null });
    watchers.delete(id);
    try {
      if (Number(readFileSync(watchPidPath(id), 'utf8').trim()) === child.pid) unlinkSync(watchPidPath(id));
    } catch {
    }
    try {
      const backoff = watchLockBackoffMs(readFileSync(logPath, 'utf8'));
      if (backoff) {
        recordWatchLock(ledgerDir, id, Date.now() + backoff);
        console.error(`watch backoff ${Math.round(backoff / 60000)}m for ${id}: session held by another process; injector detection covers it`);
      }
    } catch {
    }
  });
  child.unref();
  watchers.set(id, child);
  return { already: false, pid: child.pid, child, logPath };
}

const autoWatchRetryAt = new Map<string, number>();

// Sessions held by another process (Devin Desktop) can never be watched; the
// injector's DOM detection covers them instead. Persist the backoff so a daemon
// restart does not resume the spawn-fail loop.
const WATCH_LOCK_BACKOFF_MS = 2 * 60 * 60_000;
function watchLockPath(dir: string) { return join(dir, 'watch-lock-backoff.json'); }
export function watchLockBackoffMs(logText: string) {
  return logText.includes('already open in another process') ? WATCH_LOCK_BACKOFF_MS : 0;
}
export function watchLockUntil(dir: string, sessionId: string, nowMs = Date.now()) {
  let map: Record<string, number> = {};
  try { map = JSON.parse(readFileSync(watchLockPath(dir), 'utf8')); } catch {
  }
  const until = Number(map?.[sessionId] ?? 0);
  return Number.isFinite(until) && until > nowMs ? until : 0;
}
export function recordWatchLock(dir: string, sessionId: string, untilMs: number, nowMs = Date.now()) {
  let map: Record<string, number> = {};
  try { map = JSON.parse(readFileSync(watchLockPath(dir), 'utf8')); } catch {
  }
  map = Object.fromEntries(Object.entries(map).filter(([, until]) => Number(until) > nowMs));
  map[sessionId] = untilMs;
  const path = watchLockPath(dir);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(map));
  renameSync(tmp, path);
}

function freeLocalModel(entries: ReturnType<typeof readModelCatalog>['entries'], model: unknown) {
  return officialModelFree(entries, model) === true;
}

async function scanAutoContinuity() {
  const features = loadFeatures();
  if (!features.autoWatch && !features.autoResume) return;
  const current = await state();
  const now = Date.now();
  const queuePath = join(ledgerDir, 'queue.json');
  const queueItems = readQueue(queuePath);
  const probeIds = probeSessionIds(readProbeState(ledgerDir));
  const candidates = current.locals
    .filter((l: any) => !probeIds.has(l.id) && l.modelFree === true && l.priority > 0 && !l.watching && !l.lockPid && !l.lockOwner && ['needs_rescue', 'possibly_active'].includes(l.assessment?.status))
    .sort((a: any, b: any) => (b.priority - a.priority) || ((b.last_activity_at ?? 0) - (a.last_activity_at ?? 0)));
  if (features.autoWatch) {
    const maxWatchers = Math.max(1, Number(process.env.DEVINPP_MAX_AUTO_WATCHERS ?? 3));
    const activeCount = current.locals.filter((l: any) => l.watching).length;
    let slots = Math.max(0, maxWatchers - activeCount);
    for (const local of candidates) {
      if (!slots) break;
      if ((autoWatchRetryAt.get(local.id) ?? 0) > now) continue;
      if (watchLockUntil(ledgerDir, local.id, now)) continue;
      const started = await spawnWatcher(local.id);
      autoWatchRetryAt.set(local.id, now + 60_000);
      if (!started.already) {
        slots -= 1;
        console.error(`auto-watch armed for ${local.id} (priority ${local.priority})`);
      }
    }
  }
  if (!features.autoResume) return;
  const nowSec = Math.floor(now / 1000);
  for (const local of current.locals) {
    if (probeIds.has(local.id) || local.modelFree !== true || local.priority <= 0 || local.assessment?.status !== 'needs_rescue') continue;
    const ageSec = local.last_node_at ? nowSec - local.last_node_at : 9999;
    if (ageSec < 120) continue;
    const existing = queueItems.filter((q) => q.sessionId === local.id).at(-1);
    if (existing?.state === 'pending') continue;
    if (cancelledItemBlocksAutoRescue(existing, local.last_activity_at)) continue;
    const recentActivityAt = Date.parse(existing?.sentAt ?? existing?.createdAt ?? '') || 0;
    if (recentActivityAt && now - recentActivityAt < 30 * 60_000) continue;
    const item = addQueueItem(queuePath, local.id, recoveryPrompt('unfinished local session; automatic continuity rescue'), undefined, local.priority, 'auto-unfinished');
    queueItems.push(item);
    diagEvent('rescue.queued', { queueItemId: item.id, sessionId: local.id, reason: 'auto-unfinished' });
    console.error(`auto-rescue queued ${item.id} for ${local.id} (priority ${local.priority}); probe gates dispatch`);
    publishSse('change', { kind: 'queue', sessionId: local.id });
  }
}

async function scanCacheKeepalive() {
  if (!loadFeatures().cacheKeepalive) return;
  const current = await state();
  const nowSec = Math.floor(Date.now() / 1000);
  const queuePath = join(ledgerDir, 'queue.json');
  const queueItems = readQueue(queuePath);
  const keeperState = readCacheKeepaliveState(ledgerDir);
  const probeIds = probeSessionIds(readProbeState(ledgerDir));
  let changed = false;
  for (const local of current.locals) {
    if (probeIds.has(local.id) || keeperState.sessions?.[local.id]?.auto !== true || !cacheKeepaliveDue(local, queueItems, keeperState, nowSec)) continue;
    const item = addQueueItem(queuePath, local.id, CACHE_KEEPALIVE_PROMPT, undefined, 5, 'cache-keepalive');
    queueItems.push(item);
    keeperState.sessions = { ...(keeperState.sessions ?? {}), [local.id]: { ...(keeperState.sessions?.[local.id] ?? {}), queuedAt: new Date().toISOString() } };
    changed = true;
    console.error(`cache-keepalive queued ${item.id} for ${local.id}; experimental warm prompt`);
  }
  if (changed) {
    writeCacheKeepaliveState(ledgerDir, keeperState);
    publishSse('change', { kind: 'cache-keepalive' });
  }
}

let listCache: { at: number; sessions: any[]; error?: string } = { at: 0, sessions: [] };

const EMPTY_LEDGER_COMPUTED = () => ({ summary: summarizeData([]), usage: aggregateUsageEvents([]) });

function ledgerSessions() {
  if (!existsSync(ledgerDir)) return [];
  return readdirSync(ledgerDir).filter((f) => f.endsWith('.jsonl') && f !== 'quota-history.jsonl').map((f) => f.replace(/\.jsonl$/, ''));
}

let liveSessionsInFlight: Promise<typeof listCache> | null = null;

function refreshLiveSessions() {
  if (liveSessionsInFlight) return liveSessionsInFlight;
  const promise = (async () => {
    try {
      const client = await connectAuthed({});
      try {
        const res: any = await withTimeout(client.sessionList(), 4_000, 'ACP session/list timed out');
        const raw = Array.isArray(res) ? res : res?.sessions ?? [];
        listCache = { at: Date.now(), sessions: raw };
      } finally {
        client.dispose();
      }
    } catch (e) {
      listCache = { at: Date.now(), sessions: [], error: e instanceof Error ? e.message : String(e) };
    }
    return listCache;
  })();
  const tracked = promise.finally(() => {
    if (liveSessionsInFlight === tracked) liveSessionsInFlight = null;
  });
  liveSessionsInFlight = tracked;
  return tracked;
}

let sharedRuntimeHealth: RuntimeHealthReport | null = null;
let sharedAutoTakeover: AutoTakeoverController | null = null;

let stateCache: { at: number; key: string; value: any } | null = null;
let stateInFlight: Promise<any> | null = null;

function ledgerStateSignature() {
  try {
    let maxMtimeMs = 0;
    let count = 0;
    let totalSize = 0;
    for (const file of readdirSync(ledgerDir)) {
      if (!file.endsWith('.jsonl')) continue;
      count += 1;
      try {
        const st = statSync(join(ledgerDir, file));
        maxMtimeMs = Math.max(maxMtimeMs, st.mtimeMs);
        totalSize += st.size;
      } catch {
      }
    }
    return `${count}:${maxMtimeMs}:${totalSize}`;
  } catch {
    return 'unreadable';
  }
}

async function state() {
  const key = ledgerStateSignature();
  if (stateCache && stateCache.key === key && Date.now() - stateCache.at < 4000) return stateCache.value;
  if (stateInFlight) return stateInFlight;
  const promise = buildState().then((value) => {
    stateCache = { at: Date.now(), key: ledgerStateSignature(), value };
    return value;
  });
  const tracked = promise.finally(() => {
    if (stateInFlight === tracked) stateInFlight = null;
  });
  stateInFlight = tracked;
  return tracked;
}

async function buildState() {
  if (listCache.at === 0 || Date.now() - listCache.at > 30_000) void refreshLiveSessions();
  const live = listCache;
  const psSnapshot = await getProcessSnapshot();
  const priorities = readSessionPriorities();
  const ids = new Set<string>([...ledgerSessions()]);
  for (const s of live.sessions) ids.add(String((s as any).sessionId ?? (s as any).id ?? (s as any).name));
  const sessions = await Promise.all([...ids].filter(Boolean).map(async (id) => {
    const path = join(ledgerDir, `${id}.jsonl`);
    const computed = (existsSync(path) ? peekLedgerSummary(path) : null) ?? EMPTY_LEDGER_COMPUTED();
    const summary = computed.summary;
    const compactState = readCompactState(compactStatePath(path));
    return {
      id,
      watching: (await liveWatcherPid(id, psSnapshot)) !== null,
      live: live.sessions.some((s: any) => String(s.sessionId ?? s.id ?? s.name) === id),
      ...summary,
      usage: computed.usage,
      compaction: compactState.lastResult ? compactState : summary.compaction,
      priority: sessionPriority(id, priorities),
    };
  }));
  const sessionById = new Map(sessions.map((s) => [s.id, s]));
  const nowSec = Math.floor(Date.now() / 1000);
  const localState = peekLocalState(nowSec);
  const localRows = localState.locals;
  const burnMetrics = localState.burn;
  const cacheState = readCacheKeepaliveState(ledgerDir);
  const modelCatalog = await readModelCatalogAsync();
  const liveHooks = readLiveHookStatuses();
  const unreadState = readUnreadMap();
  const locals = await Promise.all(localRows.map(async (l) => {
    const ledger = sessionById.get(l.id);
    const liveHook = liveHooks.get(l.id) ?? null;
    const watcherPid = await liveWatcherPid(l.id, psSnapshot);
    const watching = ledger?.watching ?? watcherPid !== null;
    const lock = await liveAcpLock(l.id, psSnapshot);
    const lockOwner = lock ? (lock.ppid === watcherPid ? 'devinpp' : 'external') : null;
    const catalogEntry = findModelCatalogEntry(modelCatalog.entries, l.model);
    const contextWindow = ledger?.ctx?.size ?? catalogEntry?.contextTokens ?? null;
    const modelFree = freeLocalModel(modelCatalog.entries, l.model);
    const assessment = assessLocalSession({
      lastRole: l.last_role,
      lastNodeAt: l.last_node_at,
      nowSec,
      watching,
      lockAlive: lockOwner === 'external',
      alerts: ledger?.alerts ?? [],
      model: l.model,
      modelFree,
      tokens: l.tokens,
      contextWindow,
      stoppedTurns: ledger?.usage?.turns ?? null,
      inputTokens: ledger?.usage?.input ?? null,
      cacheReadTokens: ledger?.usage?.cache ?? null,
      liveHook,
    });
    let watcherSince = null;
    if (watcherPid) {
      try { watcherSince = Math.floor(statSync(watchPidPath(l.id)).mtimeMs / 1000); } catch {
      }
    }
    const burnWindow = burnMetrics.get(l.id) ?? null;
    const activeSession = assessment.status === 'working' || assessment.status === 'possibly_active' || lockOwner === 'external' || watching;
    const burn = assessBurnPressure(burnWindow, activeSession);
    if (burn.level !== 'none') assessment.risks.push(...burn.reasons);
    const repoIdentity = resolveRepoIdentity(l.working_directory);
    return { ...l, repoName: repoIdentity.repoName, gitBranch: repoIdentity.gitBranch, repoRoot: repoIdentity.repoRoot, unread: unreadState.sessions[l.id]?.unread === true, liveHook, watching, watcherPid, watcherSince, lockPid: lock?.pid ?? null, lockOwner, contextWindow, modelFree, modelCatalog: catalogEntry ? { uid: catalogEntry.uid, label: catalogEntry.label, free: catalogEntry.free, contextTokens: catalogEntry.contextTokens } : null, assessment, burn, burnWindow, priority: sessionPriority(l.id, priorities), cacheKeepaliveAuto: cacheState.sessions?.[l.id]?.auto === true };
  }));
  const visibleLocals = locals.filter((l) => !probeSessionIds(readProbeState(ledgerDir)).has(l.id));
  const activeFreeIds = visibleLocals.filter((l) => l.modelFree === true && (l.assessment.status === 'working' || l.assessment.status === 'possibly_active' || l.watching || (l.lockPid && l.lockOwner === 'external'))).map((l) => l.id);
  const globalRisks = [];
  if (activeFreeIds.length > 1) {
    globalRisks.push({
      kind: 'parallel_free_pressure',
      severity: 'warning',
      message: `${activeFreeIds.length} 个免费模型本地 session 同时占用速率份额`,
      evidence: activeFreeIds,
    });
  }
  if (cloudSnapshot?.quota?.weekly_percentage >= 80) {
    globalRisks.push({
      kind: 'org_weekly_budget',
      severity: 'critical',
      message: `组织周额度已到 ${cloudSnapshot.quota.weekly_percentage}%`,
      evidence: ['Desktop HUD 上报的 app.devin.ai quota'],
    });
  }
  for (const local of visibleLocals) {
    if (local.burn?.level === 'none') continue;
    globalRisks.push({
      kind: `burn_velocity:${local.id}`,
      severity: local.burn.level === 'critical' ? 'critical' : 'warning',
      message: `${local.id} ${local.burn.label}：${local.burn.reasons[0]}`,
      evidence: [local.id, ...(local.burn.reasons ?? [])],
    });
  }
  const uncappedAutomations = (cloudSnapshot?.automations ?? []).filter((a: any) => a.enabled && !a.maxAcuLimit).map((a: any) => a.name || a.id);
  if (uncappedAutomations.length) {
    globalRisks.push({
      kind: 'uncapped_enabled_automations',
      severity: 'warning',
      message: `${uncappedAutomations.length} 个启用的 cloud automation 没有 ACU 上限`,
      evidence: uncappedAutomations,
    });
  }
  const queuePath = join(ledgerDir, 'queue.json');
  const queue = readQueue(queuePath);
  const dispatching = [...new Set((await Promise.all(queue.filter((q) => q.state === 'pending').map(async (q) => ((await liveDispatchPid(q.sessionId, psSnapshot)) !== null ? q.sessionId : null)))).filter((id): id is string => id !== null))];
  const pedPolicy = loadPedPolicy();
  const doomLoopSessions = visibleLocals.filter((local) => local.liveHook?.doomLoop?.active === true).length;
  const shieldBlocks = visibleLocals.reduce((total, local) => total + Math.max(0, Number(local.liveHook?.shieldBlocks ?? 0) || 0), 0);
  const activeGateCount = visibleLocals.filter((local) => ['blocked', 'circuit_broken'].includes(String(local.liveHook?.gateStatus?.status ?? ''))).length;
  const fleetRunning = (worktreeFleet?.list({ limit: 100 }) ?? []).filter((run) => ['creating', 'running', 'verifying'].includes(run.status)).length;
  const cacheWarm = visibleLocals
    .map((local) => {
      const lastAt = Number(local.last_node_at ?? local.last_activity_at ?? 0);
      const remaining = lastAt ? Math.min(CACHE_KEEPALIVE_TTL_SEC, Math.max(0, CACHE_KEEPALIVE_TTL_SEC - (nowSec - lastAt))) : 0;
      return { id: local.id, remaining };
    })
    .filter((entry) => entry.remaining > 0)
    .sort((a, b) => b.remaining - a.remaining)[0] ?? null;
  let diagnosticsSummary = null;
  try {
    const processHealth = auditDevinProcessesCached();
    const topProcessAlert = processHealth.alerts[0];
    diagnosticsSummary = {
      totalRssBytes: processHealth.totalRssBytes,
      acpRssBytes: processHealth.acpRssBytes,
      rendererRssBytes: processHealth.rendererRssBytes,
      processCount: processHealth.processes.length,
      alertCount: processHealth.alerts.length,
      topAlert: topProcessAlert ? { severity: topProcessAlert.severity, title: topProcessAlert.code, detail: topProcessAlert.message } : null,
    };
  } catch {
  }
  const ped = {
    shieldMode: pedPolicy.safetyShield,
    doomLoopMode: pedPolicy.doomLoop,
    continuityCapsule: pedPolicy.continuityCapsule,
    finishGateCount: pedPolicy.finishGates.filter((gate) => gate.enabled).length,
    refusalFallback: pedPolicy.refusalFallback,
    shieldBlocks,
    activeGateCount,
    doomLoopSessions,
    fleetRunning,
    cacheWarmthSec: cacheWarm?.remaining ?? 0,
    cacheWarmthSessionId: cacheWarm?.id ?? null,
  };
  return { sessions, locals: visibleLocals, diagnosticsSummary, globalRisks, liveError: live.error, runtimeHealth: sharedRuntimeHealth, autoTakeover: sharedAutoTakeover?.getState() ?? null, port: PORT, repoRoot, policy: loadPolicy(), features: loadFeatures(), priorities, probe: decorateProbeState(readProbeState(ledgerDir)), queue, dispatching, injectorState: activeInjector?.state ?? 'detached', injectorError: activeInjector?.lastError ?? null, officialCloud: officialCloudStatus, pendingInteractions: interactionBroker?.list() ?? [], activeTurns: (turnRunner?.list() ?? []).filter((turn) => ['starting', 'running', 'awaiting_input'].includes(turn.status)), ped };
}


export function officialCloudHistorySnapshot(official: any) {
  return { ...official, sessions: [] };
}

async function scanOfficialCloud() {
  if (!loadFeatures().cloudOfficial) return;
  try {
    const official = await fetchOfficialCloudSnapshot();
    const priorOrgId = typeof cloudSnapshot?.orgId === 'string' ? cloudSnapshot.orgId : null;
    const sameOrg = !priorOrgId || priorOrgId === official.orgId;
    const existingSessions = sameOrg && Array.isArray(cloudSnapshot?.sessions) ? cloudSnapshot.sessions : [];
    cloudSnapshot = {
      ...official,
      sessions: existingSessions,
      sessionsAt: sameOrg ? cloudSnapshot?.sessionsAt ?? cloudSnapshot?.at : undefined,
      quotaAt: official.at,
      automationsAt: official.at,
    };
    writeCloudSnapshot(cloudSnapshot);
    recordQuotaSnapshot(officialCloudHistorySnapshot(official));
    officialCloudStatus = { lastAt: official.at, orgId: official.orgId };
    publishSse('change', { kind: 'cloud-official' });
  } catch (e) {
    officialCloudStatus = { ...officialCloudStatus, lastError: e instanceof Error ? e.message : String(e) };
  }
}

export function riskNotificationKey(risk: { kind?: string; severity?: string }) {
  return `risk:${risk.severity ?? 'unknown'}:${risk.kind ?? 'unknown'}`;
}

async function scanNotifications() {
  if (!loadFeatures().notifications) return;
  const current = await state();
  for (const local of current.locals) {
    if (local.assessment?.status === 'waiting_question') {
      await notifyOnce(
        `question:${local.id}:${local.liveHook?.promptId ?? local.liveHook?.ts ?? ''}`,
        'Devin++ 等你回答',
        `${local.id}：${local.liveHook?.toolSummary ?? local.assessment.label}`,
        30 * 60_000,
      );
      continue;
    }
    if (local.assessment?.status === 'waiting_permission') {
      await notifyOnce(
        `permission:${local.id}:${local.liveHook?.promptId ?? local.liveHook?.ts ?? ''}`,
        'Devin++ 等你授权',
        `${local.id}：${[local.liveHook?.toolName, local.liveHook?.toolSummary].filter(Boolean).join(' · ') || local.assessment.label}`,
        15 * 60_000,
      );
      continue;
    }
    if (local.assessment?.status !== 'needs_rescue') continue;
    await notifyOnce(
      `rescue:${local.id}:${local.assessment.label}`,
      'Devin++ 需要救援',
      `${local.id}：${local.assessment.label}。打开菜单栏或控制面处理。`,
      6 * 60 * 60 * 1000,
    );
  }
  for (const candidate of lifecycleNotificationCandidates(current.queue ?? [], current.probe)) {
    await notifyOnce(candidate.key, candidate.title, candidate.body, candidate.repeatMs, notificationStatePath());
  }

  for (const risk of current.globalRisks) {
    const critical = risk.severity === 'critical';
    await notifyOnce(
      riskNotificationKey(risk),
      critical ? 'Devin++ 成本告警' : 'Devin++ 成本风险',
      risk.message,
      critical ? 2 * 60 * 60 * 1000 : 12 * 60 * 60 * 1000,
    );
  }
}

function json(res: ServerResponse, data: any, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function attachment(res: ServerResponse, body: string, contentType: string, filename: string) {
  res.writeHead(200, {
    'content-type': contentType,
    'content-disposition': `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
  });
  res.end(body);
}

function localSessionsDbPath() {
  return join(process.env.HOME ?? '', '.local/share/devin/cli/sessions.db');
}


function exportSession(id: string) {
  const dbPath = join(process.env.HOME ?? '', '.local/share/devin/cli/sessions.db');
  const out: any = { exportedAt: new Date().toISOString(), sessionId: id, session: null, messages: [], ledger: [] };
  if (existsSync(dbPath)) {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    out.session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) ?? null;
    out.messages = db.prepare('SELECT node_id, created_at, chat_message, metadata FROM message_nodes WHERE session_id = ? ORDER BY created_at, node_id').all(id);
    db.close();
  }
  const ledgerPath = join(ledgerDir, `${id}.jsonl`);
  if (existsSync(ledgerPath)) out.ledger = readEvents(ledgerPath);
  return out;
}


function localSessionExistsInDb(sessionId: string) {
  const dbPath = localSessionsDbPath();
  if (!existsSync(dbPath)) return false;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    return Boolean(db.prepare('SELECT 1 FROM sessions WHERE id = ? LIMIT 1').get(sessionId));
  } catch {
    return false;
  } finally {
    try { db?.close(); } catch {
    }
  }
}

function bestEffortSessionExport(sessionId: string) {
  if (!localSessionExistsInDb(sessionId)) return null;
  try {
    return writeExport(sessionId);
  } catch {
    return null;
  }
}

function writeExport(id: string) {
  const dir = join(ledgerDir, 'exports');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${id}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(path, JSON.stringify(exportSession(id), null, 2));
  return path;
}

function listExports() {
  const dir = join(ledgerDir, 'exports');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.json')).map((file) => {
    const path = join(dir, file);
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8'));
      const messages = Array.isArray(raw.messages) ? raw.messages.length : 0;
      const ledger = Array.isArray(raw.ledger) ? raw.ledger.length : 0;
      return {
        file,
        path,
        sessionId: raw.sessionId ?? null,
        exportedAt: raw.exportedAt ?? null,
        messages,
        ledger,
        valid: Boolean(raw.sessionId) && (messages > 0 || ledger > 0),
        restorable: false,
        restoreBoundary: '官方 ACP 暂无 session import/fork API；备份用于检索、导出和人工重建，不提供一键恢复。',
      };
    } catch {
      return { file, path, valid: false, restorable: false, restoreBoundary: '备份文件不可解析' };
    }
  }).sort((a, b) => String(b.exportedAt ?? b.file).localeCompare(String(a.exportedAt ?? a.file)));
}


function quotaHistoryPath() {
  return join(ledgerDir, 'quota-history.jsonl');
}

const QUOTA_HISTORY_KEEP_LINES = 3000;
const QUOTA_HISTORY_REWRITE_LINES = 3200;
const QUOTA_SNAPSHOT_HEARTBEAT_MS = 30 * 60 * 1000;

function quotaSnapshotSignature(snapshot: any) {
  const quota = snapshot?.quota ?? {};
  const sessions = (Array.isArray(snapshot?.sessions) ? snapshot.sessions : [])
    .map((s: any) => [
      String(s?.uuid ?? ''),
      s?.acuUsed ?? null,
      s?.acuUsedIncludingChildren ?? null,
      s?.acuSinceReset ?? null,
    ])
    .sort((a: any[], b: any[]) => a[0].localeCompare(b[0]));
  return JSON.stringify({
    daily: quota.daily_percentage ?? null,
    weekly: quota.weekly_percentage ?? null,
    overage: quota.overage_balance ?? null,
    sessions,
  });
}

function writeLinesAtomic(path: string, lines: string[]) {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, lines.join('\n') + '\n');
  renameSync(tmp, path);
}

function recordQuotaSnapshot(snapshot: any) {
  if (!snapshot?.quota) return;
  const path = quotaHistoryPath();
  let lines: string[] = [];
  let last: any = null;
  let endsWithNewline = true;
  try {
    const raw = readFileSync(path, 'utf8');
    endsWithNewline = raw.length === 0 || raw.endsWith('\n');
    lines = raw.trim().split('\n').filter(Boolean);
    if (lines.length) last = JSON.parse(lines[lines.length - 1]);
  } catch {
  }
  const at = snapshot.at ?? new Date().toISOString();
  const now = Date.parse(at);
  const lastAt = Date.parse(last?.at ?? '');
  const sessions = (Array.isArray(snapshot.sessions) ? snapshot.sessions : []).map((s: any) => ({
    uuid: s.uuid,
    title: s.title,
    acuUsed: s.acuUsed,
    acuUsedIncludingChildren: s.acuUsedIncludingChildren,
    acuSinceReset: s.acuSinceReset,
    childSessionCount: s.childSessionCount,
    overageDollars: s.overageDollars,
    overageIncludingChildren: s.overageIncludingChildren,
  }));
  const entry = JSON.stringify({ at, quota: snapshot.quota, sessions });
  mkdirSync(ledgerDir, { recursive: true });
  if (!lines.length) {
    appendFileSync(path, entry + '\n');
    return;
  }
  const sameSignature = last && quotaSnapshotSignature(last) === quotaSnapshotSignature(snapshot);
  if (Number.isFinite(lastAt) && sameSignature && now - lastAt < QUOTA_SNAPSHOT_HEARTBEAT_MS) return;
  if (lines.length + 1 > QUOTA_HISTORY_REWRITE_LINES) {
    lines.push(entry);
    writeLinesAtomic(path, lines.slice(-QUOTA_HISTORY_KEEP_LINES));
  } else {
    appendFileSync(path, (endsWithNewline ? '' : '\n') + entry + '\n');
  }
}

function readQuotaHistory() {
  try {
    return readFileSync(quotaHistoryPath(), 'utf8').trim().split('\n').filter(Boolean).slice(-QUOTA_HISTORY_KEEP_LINES).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  } catch {
    return [];
  }
}

function mergePassiveMetrics(usage: ReturnType<typeof aggregateUsageEvents>, passive: PassiveMetrics | undefined) {
  if (!passive) return usage;
  if (passive.assistantTurns > usage.turns) {
    usage.input = Math.max(usage.input, passive.inputTokens);
    usage.output = Math.max(usage.output, passive.outputTokens);
    usage.cache = Math.max(usage.cache, passive.cacheReadTokens);
    usage.turns = passive.assistantTurns;
    usage.avgTps = passive.avgTps;
    usage.tps = passive.latestTps;
    usage.incompleteCoverage = false;
  }
  usage.context.compactionCompleted = Math.max(usage.context.compactionCompleted, passive.compactionRounds);
  usage.context.compactionStarted = Math.max(usage.context.compactionStarted, passive.compactionRounds);
  usage.context.maxCtxUsed = Math.max(usage.context.maxCtxUsed, passive.maxContextTokens ?? 0);
  usage.context.preCompactionTokens ??= passive.preCompactionTokens;
  usage.context.postCompactionTokens ??= passive.postCompactionTokens;
  if (usage.context.reclaimedTokens == null && passive.reclaimedTokens != null) {
    usage.context.reclaimedTokens = passive.reclaimedTokens;
    usage.context.reclaimedPct = passive.preCompactionTokens ? (passive.reclaimedTokens / passive.preCompactionTokens) * 100 : null;
  }
  usage.context.postCompactionCompleteTurns = Math.max(usage.context.postCompactionCompleteTurns, passive.postCompactionCompleteTurns);
  usage.context.postCompactionOutputTokens = Math.max(usage.context.postCompactionOutputTokens, passive.postCompactionOutputTokens);
  // per-day activity: ledger agent_stopped coverage is sparse, so take the
  // larger of the two observers per field (same max-merge semantics as totals)
  usage.days ??= {};
  for (const [day, row] of Object.entries(passive.days ?? {})) {
    const cur = usage.days[day] ??= { turns: 0, input: 0, output: 0, cache: 0, acu: null };
    cur.turns = Math.max(cur.turns, row.turns);
    cur.input = Math.max(cur.input, row.input);
    cur.output = Math.max(cur.output, row.output);
    cur.cache = Math.max(cur.cache, row.cache);
  }
  (usage as any).recent10m = passive.recent10m;
  return usage;
}

let ruleProofCache: { at: number; loaded: boolean } | null = null;
function contextRuleLoaded() {
  if (ruleProofCache && Date.now() - ruleProofCache.at < 60_000) return ruleProofCache.loaded;
  try {
    execFileSync(devinBinary(), ['rules', 'show', 'context-pressure'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
    ruleProofCache = { at: Date.now(), loaded: true };
  } catch {
    ruleProofCache = { at: Date.now(), loaded: false };
  }
  return ruleProofCache.loaded;
}

function notificationKeys() {
  try { return Object.keys(JSON.parse(readFileSync(notificationStatePath(), 'utf8'))).length; } catch { return 0; }
}

async function proofsReport() {
  const current = await state();
  const usage = await usageReportAsync();
  return {
    generatedAt: new Date().toISOString(),
    items: buildProofs({
      usageSessions: usage.sessions,
      queue: readQueue(join(ledgerDir, 'queue.json')),
      probe: current.probe,
      policy: loadPolicy(),
      injectorState: current.injectorState,
      cloud: cloudSnapshot,
      service: serviceStatus(),
      notificationKeys: notificationKeys(),
      cloudActions: readCloudActions(),
      exports: listExports(),
      ruleLoaded: contextRuleLoaded(),
    }),
  };
}

function sessionWorkingDirectory(id: string) {
  const dbPath = join(process.env.HOME ?? '', '.local/share/devin/cli/sessions.db');
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare('SELECT working_directory FROM sessions WHERE id = ?').get(id) as { working_directory?: string } | undefined;
    db.close();
    return row?.working_directory || repoRoot;
  } catch {
    return repoRoot;
  }
}

function localSessionModel(id: string) {
  const dbPath = join(process.env.HOME ?? '', '.local/share/devin/cli/sessions.db');
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare('SELECT model FROM sessions WHERE id = ?').get(id) as { model?: string } | undefined;
    db.close();
    return row?.model ?? null;
  } catch {
    return null;
  }
}

function sessionsDbSigPaths(dbPath: string) {
  return [dbPath, `${dbPath}-wal`, `${dbPath}-shm`];
}

function passiveMetricsViaWorker(dbPath: string): Promise<Map<string, PassiveMetrics>> {
  return cachedDbTask<Map<string, PassiveMetrics>>('passive-metrics', { dbPath }, { cacheKey: dbPath, sigPaths: sessionsDbSigPaths(dbPath) });
}

interface LocalDbState {
  locals: any[];
  burn: Map<string, BurnWindowMetrics>;
}

function localStateViaWorker(dbPath: string, nowSec: number): Promise<LocalDbState> {
  return cachedDbTask<LocalDbState>('local-state', { dbPath, nowSec }, { cacheKey: dbPath, sigPaths: sessionsDbSigPaths(dbPath), ttlMs: 15_000 });
}

function peekLocalState(nowSec: number): LocalDbState {
  const dbPath = localSessionsDbPath();
  return peekDbTask<LocalDbState>('local-state', { dbPath, nowSec }, { cacheKey: dbPath, sigPaths: sessionsDbSigPaths(dbPath), ttlMs: 15_000 }) ?? { locals: [], burn: new Map() };
}

function ledgerSummaryViaWorker(path: string): Promise<LedgerComputedSummary> {
  return cachedDbTask<LedgerComputedSummary>('ledger-summary', { path }, { cacheKey: path, sigPaths: [path] });
}

// Cached snapshot only: a changed file triggers a background recompute and this
// build serves the previous summary, so a request never waits on a parse.
function peekLedgerSummary(path: string): LedgerComputedSummary | null {
  return peekDbTask<LedgerComputedSummary>('ledger-summary', { path }, { cacheKey: path, sigPaths: [path] });
}

function sessionModelsViaWorker(dbPath: string): Promise<Map<string, string>> {
  return cachedDbTask<Map<string, string>>('local-session-models', { dbPath }, { cacheKey: dbPath, sigPaths: sessionsDbSigPaths(dbPath) });
}

async function usageReport(passiveMetrics: Map<string, PassiveMetrics>) {
  const sessions = [];
  const ids = new Set([...ledgerSessions(), ...passiveMetrics.keys()]);
  const probeIds = probeSessionIds(readProbeState(ledgerDir));
  const catalog = readModelCatalog();
  const [configuredModels, ledgerSummaries] = await Promise.all([
    sessionModelsViaWorker(localSessionsDbPath()),
    Promise.all([...ids].map(async (id) => {
      const path = join(ledgerDir, `${id}.jsonl`);
      return [id, existsSync(path) ? await ledgerSummaryViaWorker(path).catch(() => null) : null] as const;
    })),
  ]);
  const computedById = new Map<string, LedgerComputedSummary>();
  for (const [id, computed] of ledgerSummaries) if (computed) computedById.set(id, computed);
  for (const id of ids) {
    const ledgerComputed = computedById.get(id) ?? null;
    const computed = ledgerComputed ?? { usage: aggregateUsageEvents([]), usageByModel: aggregateUsageEventsByModel([]), usageStopRows: [] };
    const internal = probeIds.has(id);
    const passive = passiveMetrics.get(id);
    const usage = mergePassiveMetrics(structuredClone(computed.usage), passive);
    const configuredModel = configuredModels.get(id) ?? null;
    const catalogEntry = findModelCatalogEntry(catalog.entries, usage.model ?? configuredModel);
    sessions.push({
      id,
      internal,
      kind: internal ? 'probe' : 'session',
      ...usage,
      configuredModel,
      usageByModel: computed.usageByModel,
      usage24h: { turns: 0, input: 0, output: 0, cache: 0 },
      ledgerUsage: { turns: computed.usage.turns, input: computed.usage.input, output: computed.usage.output, cache: computed.usage.cache },
      modelCatalog: catalogEntry ? { uid: catalogEntry.uid, label: catalogEntry.label, free: catalogEntry.free, contextTokens: catalogEntry.contextTokens } : null,
    });
  }
  const quotaHistory = readQuotaHistory();
  const modelUsageMap = new Map<string, any>();
  const modelUsage24hMap = new Map<string, any>();
  const addModelUsage = (map: Map<string, any>, key: string, label: string, free: boolean | null, contextTokens: number | null, tokens: { turns: number; input: number; output: number; cache: number }) => {
    const row = map.get(key) ?? { model: key, label, free, contextTokens, sessions: 0, turns: 0, input: 0, output: 0, cache: 0 };
    row.sessions += 1;
    row.turns += tokens.turns;
    row.input += tokens.input;
    row.output += tokens.output;
    row.cache += tokens.cache;
    map.set(key, row);
  };
  const since24hMs = Date.now() - 86400000;
  const selectUsage24hParts = (sessionId: string) => {
    const passive24hParts = passiveMetrics.get(sessionId)?.modelUsage24h ?? [];
    const passive24hHasKnownModel = passive24hParts.some((part) => part.model !== 'unknown');
    if (passive24hParts.length && passive24hHasKnownModel) return passive24hParts;
    const ledger24hParts = aggregateUsageStopsByModel(computedById.get(sessionId)?.usageStopRows ?? [], since24hMs);
    return passive24hParts.length && !ledger24hParts.length ? passive24hParts : ledger24hParts;
  };
  const usage24hBySession = new Map<string, Array<{ model: string; turns: number; input: number; output: number; cache: number }>>();
  for (const session of sessions) {
    const parts = selectUsage24hParts(session.id).map((part) => ({
      model: part.model,
      turns: 'assistantTurns' in part ? part.assistantTurns : part.turns,
      input: 'assistantTurns' in part ? part.inputTokens : part.input,
      output: 'assistantTurns' in part ? part.outputTokens : part.output,
      cache: 'assistantTurns' in part ? part.cacheReadTokens : part.cache,
    }));
    usage24hBySession.set(session.id, parts);
    for (const part of parts) {
      session.usage24h.turns += part.turns;
      session.usage24h.input += part.input;
      session.usage24h.output += part.output;
      session.usage24h.cache += part.cache;
    }
  }
  for (const session of sessions.filter((s) => !s.internal)) {
    const passiveParts = passiveMetrics.get(session.id)?.modelUsage ?? [];
    const ledgerParts = (session.usageByModel ?? []) as Array<{ model: string; turns: number; input: number; output: number; cache: number }>;
    const passiveHasKnownModel = passiveParts.some((part) => part.model !== 'unknown');
    for (const part of usage24hBySession.get(session.id) ?? []) {
      const entry = findModelCatalogEntry(catalog.entries, part.model);
      const key = entry?.uid ?? part.model ?? 'unknown';
      addModelUsage(modelUsage24hMap, key, entry?.label ?? part.model ?? '未知模型', entry?.free ?? null, entry?.contextTokens ?? null, part);
    }
    if (passiveParts.length && (passiveHasKnownModel || !ledgerParts.length)) {
      for (const part of passiveParts) {
        const entry = findModelCatalogEntry(catalog.entries, part.model);
        const key = entry?.uid ?? part.model ?? 'unknown';
        addModelUsage(modelUsageMap, key, entry?.label ?? part.model ?? '未知模型', entry?.free ?? null, entry?.contextTokens ?? null, {
          turns: part.assistantTurns,
          input: part.inputTokens,
          output: part.outputTokens,
          cache: part.cacheReadTokens,
        });
      }
      continue;
    }
    for (const part of ledgerParts) {
      const entry = findModelCatalogEntry(catalog.entries, part.model);
      const key = entry?.uid ?? part.model ?? 'unknown';
      addModelUsage(modelUsageMap, key, entry?.label ?? part.model ?? '未知模型', entry?.free ?? null, entry?.contextTokens ?? null, part);
    }
    if (!ledgerParts.length) {
      const residual = {
        turns: Number(session.turns ?? 0),
        input: Number(session.input ?? 0),
        output: Number(session.output ?? 0),
        cache: Number(session.cache ?? 0),
      };
      if (residual.turns || residual.input || residual.output || residual.cache) addModelUsage(modelUsageMap, 'unattributed', '未归因/被动记录', null, null, residual);
    }
  }
  const modelUsage = [...modelUsageMap.values()].sort((a, b) => (b.input + b.cache) - (a.input + a.cache));
  const modelUsage24h = [...modelUsage24hMap.values()].sort((a, b) => (b.input + b.cache) - (a.input + a.cache));
  return {
    sessions,
    days: mergeDailyUsage(sessions.filter((s) => !s.internal)),
    modelUsage,
    modelUsage24h,
    quotaHistory,
    cloudUsage: analyzeCloudUsageHistory(quotaHistory),
    modelCatalog: { fetchedAt: catalog.fetchedAt, entries: catalog.entries.length, freeModels: catalog.entries.filter((entry) => entry.free).length, error: catalog.error ?? null },
    generatedAt: new Date().toISOString(),
  };
}

async function usageReportAsync() {
  const dbPath = join(process.env.HOME ?? '', '.local/share/devin/cli/sessions.db');
  const passiveMetrics = await passiveMetricsViaWorker(dbPath);
  return usageReport(passiveMetrics);
}

export const PORT = Number(process.env.DEVINPP_PORT ?? 3426);

function loadLocalWriteToken() {
  if (process.env.DEVINPP_LOCAL_WRITE_TOKEN) return process.env.DEVINPP_LOCAL_WRITE_TOKEN;
  const tokenPath = join(ledgerDir, 'write-token');
  try {
    const persisted = readFileSync(tokenPath, 'utf8').trim();
    if (persisted) return persisted;
  } catch {
  }
  const token = randomBytes(24).toString('hex');
  try {
    mkdirSync(ledgerDir, { recursive: true });
    const tmp = `${tokenPath}.${process.pid}.tmp`;
    writeFileSync(tmp, token, { mode: 0o600 });
    renameSync(tmp, tokenPath);
  } catch (error) {
    console.error(`[${new Date().toISOString()}] devinpp daemon: failed to persist write token: ${error instanceof Error ? error.message : String(error)}`);
  }
  return token;
}
export const LOCAL_WRITE_TOKEN = loadLocalWriteToken();

function trustedBrowserOrigin(req: IncomingMessage) {
  const origin = req.headers.origin;
  if (!origin) return null;
  if (req.headers['x-devinpp-token'] === LOCAL_WRITE_TOKEN) return origin;
  // devin desktop injects into a vscode-file:// origin; never trust Origin: null
  // without the local token (sandboxed iframes on untrusted sites emit Origin: null).
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === 'vscode-file:' || parsed.protocol === 'devinpp:') return origin;
    const loopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]';
    if (loopback && Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80)) === PORT) return origin;
  } catch {
  }
  return null;
}

function readdirSyncSafe(dir: string) {
  try { return readdirSync(dir); } catch { return []; }
}

function validApiSessionId(value: unknown) {
  const id = String(value ?? '');
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) ? id : null;
}

function jsonFor(req: IncomingMessage, res: ServerResponse, data: any, status = 200) {
  const origin = trustedBrowserOrigin(req);
  res.setHeader('vary', 'origin');
  if (origin) res.setHeader('access-control-allow-origin', origin);
  json(res, data, status);
}

function trustedWriteOrigin(req: IncomingMessage) {
  if (req.headers['x-devinpp-token'] === LOCAL_WRITE_TOKEN) return true;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const loopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]';
    return loopback && Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80)) === PORT;
  } catch {
    return false;
  }
}

const PWA_MANIFEST = JSON.stringify({
  name: 'Devin++ Companion',
  short_name: 'Devin++',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#09090b',
  theme_color: '#09090b',
  icons: [
    { src: '/design/devinpp-app-icon.png', sizes: '1024x1024', type: 'image/png', purpose: 'any' },
    { src: '/design/devinpp-mark-white.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  ],
});

const SERVICE_WORKER_JS = `const VERSION = 'devinpp-remote-v1';
self.addEventListener('install', (event) => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith('/api/')) return;
  event.respondWith(fetch(event.request));
});
`;

export interface StartServerOpts {
  renameSession?: (sessionId: string, title: string) => Promise<{ ok: true; sessionId: string; title: string }>;
  deleteSession?: (sessionId: string) => Promise<{ ok: true; sessionId: string }>;
}

export function serve(opts: StartServerOpts = {}) {
  diagEvent('daemon.boot', { version: packageVersion });
  process.on('uncaughtException', (error) => {
    diagEvent('daemon.uncaught', { name: error.name, message: diagError(error) });
    console.error(`[${new Date().toISOString()}] devinpp daemon: uncaughtException: ${error?.stack ?? error}`);
    process.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    diagEvent('daemon.unhandled', { message: diagError(reason) });
    console.error(`[${new Date().toISOString()}] devinpp daemon: unhandledRejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`);
    process.exit(1);
  });
  const startedAt = new Date().toISOString();
  const bootMs = Date.now();
  let latestLagMs = 0;
  let maxLagMs = 0;
  const lagWindow: Array<{ at: number; lagMs: number }> = [];
  let lagExpected = performance.now() + 1000;
  const lagSampler = setInterval(() => {
    const now = performance.now();
    const lagMs = Math.max(0, now - lagExpected);
    lagExpected = now + 1000;
    latestLagMs = lagMs;
    const nowMs = Date.now();
    lagWindow.push({ at: nowMs, lagMs });
    while (lagWindow.length && lagWindow[0].at < nowMs - 30_000) lagWindow.shift();
    maxLagMs = lagWindow.reduce((max, entry) => Math.max(max, entry.lagMs), 0);
  }, 1000);
  lagSampler.unref();
  const middleware = new MiddlewareHost();
  void middleware.load();
  interactionBroker = new InteractionBroker({
    onChange: (event) => {
      publishSse('change', { kind: 'interaction', interaction: event.view, interactionEvent: event.kind });
      if (event.kind === 'enqueued') {
        void notifyOnce(
          `interaction:${event.view.id}`,
          event.view.kind === 'question' ? 'Devin++ 等你回答' : 'Devin++ 等你授权',
          `${event.view.sessionId}：${event.view.message ?? event.view.title}`,
          0,
        ).catch(() => false);
      }
    },
  });
  turnRunner = new TurnRunner({
    ledgerDir,
    broker: interactionBroker,
    onChange: (turn) => publishSse('change', { kind: 'turn', turn }),
  });
  reviewEngine = new ReviewEngine({
    onChange: (report) => publishSse('change', { kind: 'review', report }),
  });
  worktreeFleet = new WorktreeFleet({
    turnExecutor: async ({ cwd, prompt, modelId }) => {
      if (!turnRunner) throw new Error('turn runner unavailable');
      const turn = await turnRunner.startCreate({ cwd, prompt, modelId, interactive: false, wait: true });
      return {
        turnId: turn.turnId,
        sessionId: turn.sessionId,
        status: turn.status === 'completed' ? 'completed' : turn.status === 'cancelled' ? 'cancelled' : 'failed',
        lastSnippet: turn.lastSnippet,
        error: turn.error,
      };
    },
    onChange: (run) => publishSse('change', { kind: 'fleet', run }),
  });
  const diagnosticsFunnelWindows = new Map<string, number[]>();
  function diagnosticsFunnelAllow(source: string) {
    const now = Date.now();
    const values = (diagnosticsFunnelWindows.get(source) ?? []).filter((at) => now - at < 1000);
    if (values.length >= 4) {
      diagnosticsFunnelWindows.set(source, values);
      return false;
    }
    values.push(now);
    diagnosticsFunnelWindows.set(source, values);
    if (diagnosticsFunnelWindows.size > 500) {
      for (const key of diagnosticsFunnelWindows.keys()) {
        diagnosticsFunnelWindows.delete(key);
        if (diagnosticsFunnelWindows.size <= 400) break;
      }
    }
    return true;
  }
  const remoteStore = new RemoteBridgeStore();
  let remoteServer: ReturnType<typeof createServer> | null = null;
  let remoteRunning = false;
  let remoteHost: string | null = null;
  let remotePort: number | null = null;
  let remoteError: string | null = null;

  async function stopRemoteServer() {
    if (!remoteServer) return;
    const serverToClose = remoteServer;
    remoteServer = null;
    remoteRunning = false;
    await new Promise<void>((resolve) => {
      serverToClose.close(() => resolve());
      (serverToClose as any).closeAllConnections?.();
    });
  }

  async function startRemoteServer(config: RemoteBridgeConfig) {
    await stopRemoteServer();
    const testLoopback = process.env.DEVINPP_REMOTE_TEST_BIND === '1';
    let host = resolveBindAddress(config);
    if (!host && testLoopback) host = '127.0.0.1';
    if (!host) throw new Error(`no private ${config.bindMode} IPv4 address available for remote bridge`);
    remoteServer = createServer((req, res) => { void handleRequest(req, res, 'remote'); });
    await new Promise<void>((resolve, reject) => {
      const onceError = (error: Error) => reject(error);
      remoteServer!.once('error', onceError);
      remoteServer!.listen(config.port, host, () => {
        remoteServer!.off('error', onceError);
        resolve();
      });
    });
    remoteRunning = true;
    remoteHost = host;
    remotePort = config.port;
    remoteError = null;
  }

  async function applyRemoteConfig(config: RemoteBridgeConfig) {
    if (!config.enabled) {
      await stopRemoteServer();
      remoteHost = null;
      remotePort = null;
      remoteError = null;
      return;
    }
    try {
      await startRemoteServer(config);
    } catch (error) {
      remoteRunning = false;
      remoteHost = null;
      remotePort = null;
      remoteError = error instanceof Error ? error.message : String(error);
    }
  }

  function remoteStatus() {
    const config = loadRemoteConfig(remoteStore.configPath);
    return {
      config,
      running: remoteRunning,
      host: remoteHost,
      port: remotePort,
      url: remoteRunning && remoteHost && remotePort ? `http://${remoteHost}:${remotePort}/` : null,
      error: remoteError,
      interfaces: discoverPrivateInterfaces(),
      devices: remoteStore.listDevices(),
      activeOffer: remoteStore.latestActiveOffer(),
    };
  }

  const handleRequest = async (req: IncomingMessage, res: ServerResponse, channel: 'local' | 'remote') => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
    try {
      let remoteDevice: any = null;
      if (channel === 'remote') {
        const scope = requiredRemoteScope(req.method ?? 'GET', url.pathname);
        if (scope === 'deny') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        if (url.pathname === '/api/remote/pair/redeem' && req.method === 'POST') {
          const ip = req.socket.remoteAddress ?? 'unknown';
          if (!remoteStore.checkRedeemRateLimit(ip)) return jsonFor(req, res, { error: 'too many pairing attempts' }, 429);
          const patch = await readJsonBody(req, 8 * 1024);
          try {
            const result = remoteStore.redeemPairingOffer({ offerId: String(patch.offerId ?? ''), secret: String(patch.secret ?? ''), deviceName: String(patch.deviceName ?? 'Mobile device'), ip });
            return jsonFor(req, res, { ok: true, ...result });
          } catch (error) {
            return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, Number((error as any)?.statusCode) || 400);
          }
        }
        if (scope !== 'public_pair') {
          const auth = String(req.headers.authorization ?? '');
          const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : null;
          const headerToken = typeof req.headers['x-devinpp-device-token'] === 'string' ? req.headers['x-devinpp-device-token'] : null;
          const queryToken = req.method === 'GET' && url.pathname === '/api/events/stream' ? url.searchParams.get('device_token') : null;
          const authResult = remoteStore.authenticate(bearer ?? headerToken ?? queryToken, req.socket.remoteAddress ?? 'unknown');
          if (!authResult.ok) return jsonFor(req, res, { error: authResult.error }, authResult.status);
          remoteDevice = authResult.device;
          if (!remoteDevice.scopes.includes(scope)) return jsonFor(req, res, { error: 'insufficient scope' }, 403);
          if (req.method !== 'GET' && req.method !== 'HEAD' && !remoteStore.checkWriteRateLimit(remoteDevice.id)) return jsonFor(req, res, { error: 'remote write rate limit exceeded' }, 429);
          if (url.pathname === '/api/remote/me') return jsonFor(req, res, { device: remoteDevice });
        }
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          ...(typeof req.headers.origin === 'string' ? { 'access-control-allow-origin': req.headers.origin, vary: 'origin' } : {}),
          'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS',
          'access-control-allow-headers': 'content-type,x-devinpp-token',
          'access-control-max-age': '600',
        });
        return res.end();
      }
      if (channel === 'local' && req.method !== 'GET' && req.method !== 'HEAD' && !trustedWriteOrigin(req)) {
        return jsonFor(req, res, { error: 'untrusted origin' }, 403);
      }
      if (url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
        return res.end(uiHtml);
      }
      if (url.pathname === '/tray') {
        if (remoteDevice) return jsonFor(req, res, { error: 'forbidden' }, 403);
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
        return res.end(trayHtml);
      }
      // ---- ultra-light hud-state: never blocks on subprocesses; reads caches only ----
      if (url.pathname === '/api/hud-state' && req.method === 'GET') {
        if (!stateCache) void state();
        const current = stateCache?.value ?? null;
        const localsList = Array.isArray(current?.locals) ? current.locals : [];
        const attentionStatuses = new Set(['waiting_question', 'waiting_permission', 'needs_rescue']);
        const waitingCount = localsList.filter((l: any) => attentionStatuses.has(l?.assessment?.status)).length
          + (Array.isArray(current?.pendingInteractions) ? current.pendingInteractions.length : 0);
        const runningIds = new Set();
        for (const l of localsList) if (l?.assessment?.status === 'working' && l?.id) runningIds.add(l.id);
        for (const t of Array.isArray(current?.activeTurns) ? current.activeTurns : []) {
          if (t?.sessionId) runningIds.add(t.sessionId);
        }
        const runningCount = runningIds.size;
        const rh = current?.runtimeHealth ?? sharedRuntimeHealth ?? {};
        const activeTurnsCount = Number(rh?.devinApp?.activeTurnsCount ?? (Array.isArray(current?.activeTurns) ? current.activeTurns.length : 0)) || 0;
        const prime = localsList.find((l: any) => l?.assessment?.status === 'working') ?? localsList[0] ?? null;
        let cacheHotSec: number | null = null;
        if (prime) {
          const nowSecHud = Math.floor(Date.now() / 1000);
          const lastAt = Number(prime.last_node_at ?? prime.last_activity_at ?? 0);
          if (lastAt) {
            const remaining = CACHE_KEEPALIVE_TTL_SEC - (nowSecHud - lastAt);
            cacheHotSec = remaining > 0 ? remaining : 0;
          }
        }
        let cliSkew = false;
        let cliSelectedVersion: string | null = null;
        try {
          const cachedBridge = peekCliBridgeSnapshot();
          cliSkew = cachedBridge?.binaries?.hasVersionSkew === true;
          const preferred = cachedBridge?.binaries?.preferredBinary;
          cliSelectedVersion = cachedBridge?.binaries?.binaries?.find((b: any) => b.path === preferred)?.version ?? null;
        } catch {
        }
        return jsonFor(req, res, {
          ok: true,
          port: PORT,
          injectorState: activeInjector?.state ?? 'detached',
          devinAppStatus: rh?.devinApp?.status ?? null,
          activeTurnsCount,
          pendingInteractionsCount: Array.isArray(current?.pendingInteractions) ? current.pendingInteractions.length : 0,
          runningCount,
          waitingCount,
          weeklyQuotaPct: typeof cloudSnapshot?.quota?.weekly_percentage === 'number' ? cloudSnapshot.quota.weekly_percentage : null,
          weeklyResetLabel: cloudSnapshot?.quota?.weekly_reset_label ?? cloudSnapshot?.quota?.reset_label ?? null,
          cacheHotSec,
          cliSkew,
          cliSelectedVersion,
          primeSession: prime ? { id: prime.id, title: prime.title ?? null, cwd: prime.working_directory ?? null, branch: prime.git_branch ?? null, model: prime.model ?? null, status: prime.assessment?.status ?? null } : null,
        });
      }
      // ---- phase F1: cli-bridge / prompt presets / task board (strictly local-only, fail-closed on remote) ----
      if (url.pathname.startsWith('/api/cli-bridge') || url.pathname.startsWith('/api/prompts') || url.pathname.startsWith('/api/tasks')) {
        if (remoteDevice) return jsonFor(req, res, { error: 'forbidden' }, 403);
      }
      if (url.pathname === '/api/cli-bridge' && req.method === 'GET') {
        const snapshot = await readCliBridgeSnapshot({
          force: url.searchParams.get('refresh') === '1',
          cwd: url.searchParams.get('cwd') ?? undefined,
        });
        return jsonFor(req, res, snapshot);
      }
      if (url.pathname === '/api/cli-bridge/config' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        try {
          const config = updateDevinConfig({
            ...(patch && typeof patch === 'object' && 'compactionThresholdTokens' in patch ? { compactionThresholdTokens: patch.compactionThresholdTokens } : {}),
            ...(patch && typeof patch === 'object' && 'subagentModel' in patch ? { subagentModel: patch.subagentModel } : {}),
            ...(patch && typeof patch === 'object' && 'approvalMode' in patch ? { approvalMode: patch.approvalMode } : {}),
            ...(patch && typeof patch === 'object' && 'respectWorkspaceTrust' in patch ? { respectWorkspaceTrust: patch.respectWorkspaceTrust } : {}),
          });
          return jsonFor(req, res, { ok: true, config });
        } catch (error) {
          return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, 400);
        }
      }
      if (url.pathname === '/api/cli-bridge/mcp/toggle' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        try {
          if (typeof patch?.name !== 'string' || typeof patch?.enabled !== 'boolean') return jsonFor(req, res, { error: 'name (string) and enabled (boolean) required' }, 400);
          return jsonFor(req, res, await toggleMcpServer(patch.name, patch.enabled));
        } catch (error) {
          return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, 400);
        }
      }
      if (url.pathname === '/api/cli-bridge/mcp/add' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        try {
          return jsonFor(req, res, await addMcpServer({
            name: String(patch?.name ?? ''),
            transport: patch?.transport,
            ...(typeof patch?.url === 'string' ? { url: patch.url } : {}),
            ...(typeof patch?.command === 'string' ? { command: patch.command } : {}),
            ...(Array.isArray(patch?.args) ? { args: patch.args } : {}),
          }));
        } catch (error) {
          return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, 400);
        }
      }
      if (url.pathname === '/api/cli-bridge/mcp/remove' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        try {
          if (typeof patch?.name !== 'string') return jsonFor(req, res, { error: 'name required' }, 400);
          return jsonFor(req, res, await removeMcpServer(patch.name));
        } catch (error) {
          return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, 400);
        }
      }
      if (url.pathname === '/api/cli-bridge/daemon' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        try {
          if (!['start', 'stop'].includes(patch?.action)) return jsonFor(req, res, { error: 'action must be start|stop' }, 400);
          return jsonFor(req, res, await controlDevinDaemon(patch.action));
        } catch (error) {
          return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, 400);
        }
      }
      if (url.pathname === '/api/cli-bridge/plugins' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        try {
          if (!['update', 'prune'].includes(patch?.action)) return jsonFor(req, res, { error: 'action must be update|prune' }, 400);
          return jsonFor(req, res, await runPluginsOp(patch.action));
        } catch (error) {
          return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, 400);
        }
      }
      if (url.pathname === '/api/cli-bridge/forward/start' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        try {
          const forward = await startCloudForward({ session: String(patch?.session ?? ''), localPort: Number(patch?.localPort), remotePort: Number(patch?.remotePort) });
          return jsonFor(req, res, { ok: true, forward });
        } catch (error) {
          return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, 400);
        }
      }
      if (url.pathname === '/api/cli-bridge/forward/stop' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        if (typeof patch?.id !== 'string') return jsonFor(req, res, { error: 'id required' }, 400);
        const stopped = stopCloudForward(patch.id);
        return jsonFor(req, res, { ok: stopped }, stopped ? 200 : 404);
      }
      if (url.pathname === '/api/prompts' && req.method === 'GET') {
        return jsonFor(req, res, { presets: listPromptPresets() });
      }
      if (url.pathname === '/api/prompts' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        try {
          const preset = upsertPromptPreset({
            ...(typeof patch?.id === 'string' ? { id: patch.id } : {}),
            slug: String(patch?.slug ?? ''),
            title: String(patch?.title ?? ''),
            ...(typeof patch?.description === 'string' ? { description: patch.description } : {}),
            body: String(patch?.body ?? ''),
            ...(Array.isArray(patch?.tags) ? { tags: patch.tags } : {}),
          });
          return jsonFor(req, res, { ok: true, preset });
        } catch (error) {
          return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, 400);
        }
      }
      if (url.pathname === '/api/prompts/delete' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        try {
          if (typeof patch?.id !== 'string') return jsonFor(req, res, { error: 'id required' }, 400);
          const deleted = deletePromptPreset(patch.id);
          return jsonFor(req, res, { ok: deleted }, deleted ? 200 : 404);
        } catch (error) {
          return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, 400);
        }
      }
      if (url.pathname === '/api/prompts/expand' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        if (typeof patch?.preset !== 'string') return jsonFor(req, res, { error: 'preset required' }, 400);
        const expanded = expandPromptPreset(patch.preset, typeof patch.args === 'string' ? patch.args : '');
        if (!expanded.ok) return jsonFor(req, res, { ok: false, error: expanded.error ?? null, missing: expanded.missing ?? null }, expanded.error ? 404 : 400);
        return jsonFor(req, res, { ok: true, text: expanded.text, preset: { id: expanded.preset.id, slug: expanded.preset.slug, title: expanded.preset.title } });
      }
      if (url.pathname === '/api/prompts/reset' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        if (typeof patch?.slug !== 'string') return jsonFor(req, res, { error: 'slug required' }, 400);
        const result = resetPromptPreset(patch.slug);
        if (!result.ok) return jsonFor(req, res, result, 400);
        return jsonFor(req, res, result);
      }
      if (url.pathname === '/api/cli-bridge/launch-session' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        try {
          const result = await launchSandboxedCliSession({
            prompt: String(patch?.prompt ?? ''),
            ...(typeof patch?.cwd === 'string' ? { cwd: patch.cwd } : {}),
            ...(typeof patch?.permissionMode === 'string' ? { permissionMode: patch.permissionMode } : {}),
            ...(typeof patch?.sandbox === 'boolean' ? { sandbox: patch.sandbox } : {}),
            ...(typeof patch?.model === 'string' ? { model: patch.model } : {}),
          });
          return jsonFor(req, res, result, result.ok ? 200 : 400);
        } catch (error) {
          return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, 400);
        }
      }
      if (url.pathname === '/api/tasks' && req.method === 'GET') {
        return jsonFor(req, res, { tasks: listTasks() });
      }
      if (url.pathname === '/api/tasks' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        try {
          const task = createTask({
            title: String(patch?.title ?? ''),
            ...(typeof patch?.body === 'string' ? { body: patch.body } : {}),
            ...(typeof patch?.priority === 'string' ? { priority: patch.priority } : {}),
            ...(typeof patch?.cwd === 'string' ? { cwd: patch.cwd } : {}),
          });
          return jsonFor(req, res, { ok: true, task });
        } catch (error) {
          return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, 400);
        }
      }
      if (url.pathname === '/api/tasks/update' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        try {
          if (typeof patch?.id !== 'string') return jsonFor(req, res, { error: 'id required' }, 400);
          const task = updateTask(patch.id, {
            ...(typeof patch.title === 'string' ? { title: patch.title } : {}),
            ...(typeof patch.body === 'string' ? { body: patch.body } : {}),
            ...(typeof patch.status === 'string' ? { status: patch.status } : {}),
            ...(typeof patch.priority === 'string' ? { priority: patch.priority } : {}),
            ...('cwd' in (patch ?? {}) ? { cwd: patch.cwd ?? null } : {}),
            ...('sessionId' in (patch ?? {}) ? { sessionId: patch.sessionId ?? null } : {}),
          });
          if (!task) return jsonFor(req, res, { error: 'task not found' }, 404);
          return jsonFor(req, res, { ok: true, task });
        } catch (error) {
          return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, 400);
        }
      }
      if (url.pathname === '/api/tasks/delete' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        if (typeof patch?.id !== 'string') return jsonFor(req, res, { error: 'id required' }, 400);
        const deleted = deleteTask(patch.id);
        return jsonFor(req, res, { ok: deleted }, deleted ? 200 : 404);
      }
      if (url.pathname === '/api/tasks/start' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        if (typeof patch?.id !== 'string') return jsonFor(req, res, { error: 'id required' }, 400);
        const task = listTasks().find((t) => t.id === patch.id);
        if (!task) return jsonFor(req, res, { error: 'task not found' }, 404);
        if (!turnRunner) return jsonFor(req, res, { error: 'turn runner unavailable' }, 500);
        let cwd: string;
        try {
          cwd = validateWorkspacePath(String(task.cwd ?? patch.cwd ?? ''), discoverWorkspaces(), channel === 'local');
        } catch (error) {
          return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, 400);
        }
        const prompt = formatTaskPrompt(task).slice(0, 8000);
        const turn = await turnRunner.startCreate({ cwd, prompt, modelId: null, wait: false });
        updateTask(task.id, { status: 'in_progress', sessionId: turn.sessionId ?? null });
        publishSse('change', { kind: 'task-start', taskId: task.id, sessionId: turn.sessionId });
        return jsonFor(req, res, { ok: true, task: { ...task, status: 'in_progress', sessionId: turn.sessionId }, turn }, 202);
      }
      if (url.pathname === '/design/devinpp-logo.svg' || url.pathname === '/design/devinpp-favicon.svg') {
        res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-cache' });
        return res.end(readFileSync(join(repoRoot, 'design', url.pathname.endsWith('favicon.svg') ? 'devinpp-favicon.svg' : 'devinpp-logo.svg')));
      }
      if (url.pathname === '/design/devinpp-mark-white.png' || url.pathname === '/design/devinpp-app-icon.png') {
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-cache' });
        return res.end(readFileSync(join(repoRoot, 'design', url.pathname.endsWith('app-icon.png') ? 'devinpp-app-icon.png' : 'devinpp-mark-white.png')));
      }
      if (url.pathname === '/manifest.webmanifest') {
        res.writeHead(200, { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'no-cache' });
        return res.end(PWA_MANIFEST);
      }
      if (url.pathname === '/sw.js') {
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-cache' });
        return res.end(SERVICE_WORKER_JS);
      }
      if (url.pathname === '/api/identity') return jsonFor(req, res, { service: 'devinpp', repoRoot });
      if (url.pathname === '/api/diagnostics/log' && req.method === 'POST') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const patch = await readJsonBody(req, 8 * 1024);
        const normalized = normalizeDiagnosticsClientEvent(patch);
        if (!normalized.ok) return jsonFor(req, res, { error: normalized.error }, 400);
        const source = `${req.socket.remoteAddress ?? 'unknown'}:${normalized.role}`;
        if (!diagnosticsFunnelAllow(source)) return jsonFor(req, res, { error: 'diagnostics log rate limit exceeded' }, 429);
        const written = diagnosticsLog.write(normalized.role, normalized.event, normalized.detail);
        return jsonFor(req, res, { ok: written }, written ? 202 : 500);
      }
      if (url.pathname === '/api/diagnostics/bundle' && req.method === 'GET') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        return jsonFor(req, res, {
          generatedAt: new Date().toISOString(),
          system: {
            os: `${process.platform} ${process.arch} ${osRelease()}`,
            node: process.version,
            version: packageVersion,
            uptimeSec: Math.max(0, Math.floor((Date.now() - bootMs) / 1000)),
          },
          health: latestRuntimeHealth ?? sharedRuntimeHealth,
          recentEvents: tailDiagnosticsEntries(ledgerDir, 200),
        });
      }
      if (url.pathname === '/api/health') {
        return jsonFor(req, res, {
          ok: true,
          service: 'devinpp',
          version: packageVersion,
          pid: process.pid,
          port: PORT,
          repoRoot,
          startedAt,
          uptimeSec: Math.max(0, Math.floor((Date.now() - bootMs) / 1000)),
          eventLoopLagMs: Math.round(latestLagMs * 100) / 100,
          maxEventLoopLagMs: Math.round(maxLagMs * 100) / 100,
          injectorState: activeInjector?.state ?? 'detached',
          injectorError: activeInjector?.lastError ?? null,
          runtimeHealth: latestRuntimeHealth,
          autoTakeover: autoTakeover.getState(),
        });
      }

      if (url.pathname === '/api/doctor' && req.method === 'GET') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        await refreshRuntimeHealth();
        const health = latestRuntimeHealth ?? sharedRuntimeHealth;
        const checks: Array<{ id: string; title: string; status: 'pass' | 'warn' | 'fail'; detail: string; fixAction?: { id: string; label: string; destructive?: boolean } }> = [];
        const nodeMajor = Number(process.versions.node.split('.')[0]);
        checks.push({ id: 'node', title: 'Node.js 运行时', status: nodeMajor >= 24 ? 'pass' : 'fail', detail: `${process.version}${nodeMajor >= 24 ? '' : '；需要 >= 24'}` });
        const lagMs = health?.daemon.maxEventLoopLagMs ?? maxLagMs;
        const daemonOk = (health?.daemon.status ?? 'running') === 'running' && lagMs < 200;
        checks.push({
          id: 'daemon',
          title: 'Devin++ Daemon',
          status: daemonOk ? 'pass' : 'warn',
          detail: `pid ${process.pid} · :${PORT} · 滞后 ${Math.round(lagMs)}ms · launchd ${health?.daemon.launchdInstalled ? (health.daemon.launchdRunning ? '运行中' : '已安装未运行') : '未安装'}`,
          fixAction: health?.daemon.launchdInstalled ? undefined : { id: 'install_service', label: '安装 launchd 服务' },
        });
        const devinApp = health?.devinApp;
        checks.push({
          id: 'desktop',
          title: 'Devin Desktop',
          status: devinApp?.status === 'running_attached' ? 'pass' : devinApp?.status === 'running_unattached' ? 'warn' : 'fail',
          detail: devinApp?.message ?? '状态未知',
          fixAction: devinApp && devinApp.status !== 'running_attached' && devinApp.installed ? { id: 'mount_desktop', label: devinApp.status === 'running_unattached' ? '重启并挂载 Devin Desktop' : '启动 Devin Desktop' } : undefined,
        });
        const hudStatus = health?.debugger.status ?? 'detached';
        checks.push({ id: 'hud', title: 'HUD 注入器', status: hudStatus === 'live' || hudStatus === 'attached' ? 'pass' : hudStatus === 'stale' ? 'warn' : 'fail', detail: health?.debugger.message ?? hudStatus });
        const cliBin = (() => { try { return devinBinary(); } catch { return null; } })();
        const dbExists = existsSync(join(process.env.HOME ?? '', '.local/share/devin/cli/sessions.db'));
        checks.push({ id: 'devin_cli', title: 'Devin CLI 与本地存储', status: cliBin && dbExists ? 'pass' : 'fail', detail: `${cliBin ?? 'devin CLI 缺失'} · sessions.db ${dbExists ? '存在' : '缺失'}` });
        const guardInstalled = existsSync(join(process.env.HOME ?? '', '.config/devinpp/plugins/devinpp-context-guard'));
        const hooksActive = readdirSyncSafe(liveStatusDir()).length > 0;
        checks.push({
          id: 'hooks',
          title: 'Context Guard 与实时钩子',
          status: guardInstalled && hooksActive ? 'pass' : guardInstalled ? 'warn' : 'fail',
          detail: guardInstalled ? (hooksActive ? '插件已安装，钩子有实时状态' : '插件已安装，尚无实时钩子状态') : 'context-guard 插件未安装',
          fixAction: guardInstalled ? undefined : { id: 'configure_hooks', label: '配置 Context Guard 钩子' },
        });
        try {
          const processHealth = auditDevinProcessesCached();
          const totalGb = (processHealth.totalRssBytes / 1024 ** 3).toFixed(1);
          checks.push({
            id: 'processes',
            title: 'Devin 进程内存',
            status: processHealth.alerts.some((alert) => alert.severity === 'critical') ? 'fail' : processHealth.alerts.length ? 'warn' : 'pass',
            detail: `${processHealth.processes.length} 个进程共 ${totalGb}GB RSS${processHealth.alerts.length ? ` · ${processHealth.alerts[0].message}` : ''}`,
          });
        } catch {
          checks.push({ id: 'processes', title: 'Devin 进程内存', status: 'warn', detail: '进程快照不可用' });
        }
        try {
          const skills = auditDevinSkills();
          checks.push({
            id: 'skills',
            title: '技能软链健康',
            status: skills.totalBrokenSymlinks > 0 ? 'warn' : 'pass',
            detail: `${skills.totalValid} 个有效技能 · ${skills.totalBrokenSymlinks} 个坏软链`,
            fixAction: skills.totalBrokenSymlinks > 0 ? { id: 'clean_broken_skills', label: '清理坏软链', destructive: true } : undefined,
          });
        } catch {
          checks.push({ id: 'skills', title: '技能软链健康', status: 'warn', detail: '技能审计不可用' });
        }
        const overall = checks.some((check) => check.status === 'fail') ? 'fail' : checks.some((check) => check.status === 'warn') ? 'warn' : 'pass';
        return jsonFor(req, res, { generatedAt: new Date().toISOString(), overall, runtimeHealth: health, autoTakeover: autoTakeover.getState(), checks });
      }

      if (url.pathname === '/api/desktop/launch' && req.method === 'POST') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const patch = await readJsonBody(req);
        const result = await launchOrMountDesktop({
          port: typeof patch.port === 'number' ? patch.port : cdpPort,
          restartIfUnattached: patch.restartIfUnattached === true,
          force: patch.force === true,
          activeTurnsCount: liveActiveTurnsCount(),
          onCdpReady: async () => {
            autoTakeover.markManagedLaunch();
            await activeInjector?.tick();
          },
        });
        await refreshRuntimeHealth();
        publishSse('change', { kind: 'desktop-launch', action: result.action, ok: result.ok });
        return jsonFor(req, res, result, result.ok || result.needsConfirm ? 200 : 500);
      }

      if (url.pathname === '/api/desktop/activate' && req.method === 'POST') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const ok = await activateDesktop();
        return jsonFor(req, res, { ok });
      }

      if (url.pathname === '/api/desktop/auto-takeover' && req.method === 'POST') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const patch = await readJsonBody(req);
        if (typeof patch.enabled !== 'boolean') return jsonFor(req, res, { error: 'enabled must be boolean' }, 400);
        const features = loadFeatures();
        features.autoTakeover = patch.enabled;
        saveFeatures(features);
        autoTakeover.setEnabled(patch.enabled);
        publishSse('change', { kind: 'auto-takeover' });
        return jsonFor(req, res, { ok: true, autoTakeover: autoTakeover.getState() });
      }

      if (url.pathname === '/api/doctor/fix' && req.method === 'POST') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const patch = await readJsonBody(req);
        const action = String(patch.action ?? '');
        if (action === 'install_service') {
          const installed = installService();
          publishSse('change', { kind: 'doctor-fix' });
          return jsonFor(req, res, { ok: true, ...installed });
        }
        if (action === 'restart_service') {
          setTimeout(() => {
            try {
              const child = spawn('launchctl', ['kickstart', '-k', `gui/${process.getuid!()}/ai.devinpp.daemon`], { detached: true, stdio: 'ignore' });
              child.unref();
            } catch {
            }
          }, 150).unref();
          return jsonFor(req, res, { ok: true, restarting: true });
        }
        if (action === 'configure_hooks') {
          const script = join(repoRoot, 'scripts', 'install-context-guard-plugin.sh');
          const result = await new Promise<{ status: number; stdout: string; stderr: string }>((resolve) => {
            execFile('sh', [script], { encoding: 'utf8', timeout: 30_000 }, (error, stdout, stderr) => {
              resolve({
                status: error ? (typeof (error as { code?: number }).code === 'number' ? (error as { code?: number }).code! : 1) : 0,
                stdout: typeof stdout === 'string' ? stdout : '',
                stderr: typeof stderr === 'string' ? stderr : '',
              });
            });
          });
          if (result.status !== 0) {
            return jsonFor(req, res, { ok: false, error: (result.stderr || result.stdout || 'install-context-guard-plugin.sh failed').trim().slice(0, 500) }, 500);
          }
          publishSse('change', { kind: 'doctor-fix' });
          return jsonFor(req, res, { ok: true, detail: result.stdout.trim().slice(0, 500) || 'context-guard 插件已安装' });
        }
        if (action === 'clean_broken_skills') {
          const dryRun = patch.confirm !== true;
          const result = cleanBrokenSkillSymlinks({ dryRun });
          publishSse('change', { kind: 'doctor-fix' });
          return jsonFor(req, res, { ok: true, dryRun, result });
        }
        if (action === 'mount_desktop') {
          const result = await launchOrMountDesktop({
            port: cdpPort,
            restartIfUnattached: patch.confirm === true,
            force: false,
            activeTurnsCount: liveActiveTurnsCount(),
            onCdpReady: async () => {
              autoTakeover.markManagedLaunch();
              await activeInjector?.tick();
            },
          });
          await refreshRuntimeHealth();
          publishSse('change', { kind: 'desktop-launch', action: result.action, ok: result.ok });
          return jsonFor(req, res, result, result.ok || result.needsConfirm ? 200 : 500);
        }
        return jsonFor(req, res, { error: 'unsupported fix action' }, 400);
      }
      if (url.pathname === '/api/state') return jsonFor(req, res, await state());
      if (url.pathname === '/api/live-hooks') return jsonFor(req, res, { hooks: [...readLiveHookStatuses().values()] });
      if (url.pathname === '/api/ped/status' && req.method === 'GET') {
        return jsonFor(req, res, { policy: loadPedPolicy(), capsules: listCapsules(), shieldAudit: readShieldAudit(50) });
      }
      if (url.pathname === '/api/reviews' && req.method === 'GET') {
        return jsonFor(req, res, { reviews: reviewEngine?.list(30) ?? listReviewReports() });
      }
      if (url.pathname === '/api/review' && req.method === 'GET') {
        const id = String(url.searchParams.get('id') ?? '');
        const review = reviewEngine?.get(id) ?? readReviewReport(id);
        if (!review) return jsonFor(req, res, { error: 'review not found' }, 404);
        return jsonFor(req, res, { review });
      }
      if (url.pathname === '/api/fleet' && req.method === 'GET') {
        return jsonFor(req, res, { runs: worktreeFleet?.list({ includeRemoved: url.searchParams.get('all') === '1', groupId: url.searchParams.get('groupId') ?? undefined }) ?? [] });
      }
      if (url.pathname === '/api/fleet/patch' && req.method === 'GET') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const id = String(url.searchParams.get('id') ?? '');
        if (!worktreeFleet) return jsonFor(req, res, { error: 'fleet unavailable' }, 500);
        return jsonFor(req, res, { id, patch: worktreeFleet.patch(id) });
      }
      if (url.pathname === '/api/hygiene' && req.method === 'GET') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const logRetentionDays = url.searchParams.get('days') ? Number(url.searchParams.get('days')) : undefined;
        const shareDir = devinShareRoot();
        const hygieneReport = await cachedDbTask('hygiene', { shareDir, logRetentionDays }, { cacheKey: `${shareDir}:${logRetentionDays ?? 'default'}`, sigPaths: sessionsDbSigPaths(join(shareDir, 'cli', 'sessions.db')) });
        return jsonFor(req, res, hygieneReport);
      }
      if (url.pathname === '/api/diagnostics' && req.method === 'GET') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const includeSecrets = url.searchParams.get('secrets') === '1';
        const health = auditDesktopHealth({ includeSecrets: false });
        if (includeSecrets) {
          const dbPath = localSessionsDbPath();
          (health as any).secrets = await cachedDbTask('diagnostics-secrets', { dbPath }, { cacheKey: dbPath, sigPaths: sessionsDbSigPaths(dbPath) });
        }
        return jsonFor(req, res, health);
      }
      if (url.pathname === '/api/diagnostics/clean-broken-skills' && req.method === 'POST') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const patch = await readJsonBody(req);
        const result = cleanBrokenSkillSymlinks({ dryRun: patch.dryRun !== false });
        return jsonFor(req, res, { ok: true, result });
      }
      if (url.pathname === '/api/plans' && req.method === 'GET') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const name = url.searchParams.get('name');
        const sessionId = url.searchParams.get('sessionId');
        if (name != null) {
          const plan = readPlanVaultFile(name);
          if (!plan) return jsonFor(req, res, { error: 'plan not found' }, 404);
          return jsonFor(req, res, { ok: true, plan });
        }
        if (sessionId != null) {
          const validSessionId = validApiSessionId(sessionId);
          if (!validSessionId) return jsonFor(req, res, { error: 'invalid sessionId' }, 400);
          return jsonFor(req, res, { ok: true, sessionId: validSessionId, plans: findSessionPlans(validSessionId, { dbPath: localSessionsDbPath() }) });
        }
        return jsonFor(req, res, { ok: true, plans: listPlanVault() });
      }
      if (url.pathname === '/api/memory' && req.method === 'GET') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const source = url.searchParams.get('source');
        const name = url.searchParams.get('name');
        if (source != null || name != null) {
          if ((source !== 'memory' && source !== 'parent_summary') || !name) return jsonFor(req, res, { error: 'memory file not found' }, 404);
          const file = readMemoryVaultFile(source, name);
          if (!file) return jsonFor(req, res, { error: 'memory file not found' }, 404);
          return jsonFor(req, res, file);
        }
        return jsonFor(req, res, { entries: listMemoryVault() });
      }
      if (url.pathname === '/api/usage') return jsonFor(req, res, await usageReportAsync());
      if (url.pathname === '/api/search') {
        const role = url.searchParams.get('role');
        return jsonFor(req, res, searchSessions(localSessionsDbPath(), url.searchParams.get('q') ?? '', {
          limit: Number(url.searchParams.get('limit') ?? 30),
          sessionId: url.searchParams.get('session') || undefined,
          role: role === 'user' || role === 'assistant' ? role : undefined,
          project: url.searchParams.get('project') || undefined,
        }));
      }
      if (url.pathname === '/api/session/transcript') {
        const id = validApiSessionId(url.searchParams.get('session'));
        if (!id) return jsonFor(req, res, { error: 'invalid session' }, 400);
        const transcript = readSessionTranscript(localSessionsDbPath(), id, {
          limit: Number(url.searchParams.get('limit') ?? 80),
          aroundNodeId: url.searchParams.get('around') != null ? Number(url.searchParams.get('around')) : undefined,
          includeThinking: url.searchParams.get('thinking') === '1',
        });
        if (!transcript) return jsonFor(req, res, { error: 'session transcript not found' }, 404);
        return jsonFor(req, res, transcript);
      }
      if (url.pathname === '/api/analytics') {
        const dbPath = localSessionsDbPath();
        const includeSessionBytes = url.searchParams.get('fast') !== '1';
        const report = await cachedDbTask('analytics', { dbPath, includeSessionBytes }, { cacheKey: `${dbPath}:${includeSessionBytes}`, sigPaths: sessionsDbSigPaths(dbPath) });
        return jsonFor(req, res, report);
      }
      if (url.pathname === '/api/usage/export') {
        const format = url.searchParams.get('format') ?? 'json';
        const section = ['sessions', 'models', 'days', 'projects'].includes(url.searchParams.get('section') ?? '') ? url.searchParams.get('section') as 'sessions' | 'models' | 'days' | 'projects' : 'sessions';
        const report = await usageReportAsync();
        const exportDbPath = localSessionsDbPath();
        const exportAnalytics = await cachedDbTask<any>('analytics', { dbPath: exportDbPath, includeSessionBytes: false }, { cacheKey: `${exportDbPath}:false`, sigPaths: sessionsDbSigPaths(exportDbPath) });
        const projects = exportAnalytics.projects;
        if (format === 'csv') return attachment(res, renderUsageCsv(report, section, projects), 'text/csv; charset=utf-8', `devinpp-${section}.csv`);
        if (format === 'md') return attachment(res, renderUsageMarkdown(report, projects), 'text/markdown; charset=utf-8', 'devinpp-usage.md');
        const data = section === 'projects' ? { section, projects, generatedAt: report.generatedAt } : { section, rows: section === 'sessions' ? report.sessions : section === 'models' ? report.modelUsage : report.days, generatedAt: report.generatedAt };
        res.setHeader('content-disposition', `attachment; filename="devinpp-${section}.json"`);
        return jsonFor(req, res, data);
      }
      if (channel === 'local' && url.pathname === '/api/remote/status' && req.method === 'GET') return jsonFor(req, res, remoteStatus());
      if (channel === 'local' && url.pathname === '/api/remote/config' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        if (patch.bindMode != null && !['tailscale', 'lan'].includes(patch.bindMode)) return jsonFor(req, res, { error: 'bindMode must be tailscale or lan' }, 400);
        if (patch.port != null && (!Number.isInteger(Number(patch.port)) || Number(patch.port) < 1 || Number(patch.port) > 65535)) return jsonFor(req, res, { error: 'port must be 1..65535' }, 400);
        if (patch.host != null && typeof patch.host !== 'string') return jsonFor(req, res, { error: 'host must be a string or null' }, 400);
        const bindMode = patch.bindMode ?? loadRemoteConfig(remoteStore.configPath).bindMode;
        const host = patch.host === null ? null : typeof patch.host === 'string' && patch.host.trim() ? patch.host.trim() : undefined;
        const testLoopback = process.env.DEVINPP_REMOTE_TEST_BIND === '1' && host === '127.0.0.1';
        if (host && !isAllowedBindAddress(host, bindMode) && !testLoopback) return jsonFor(req, res, { error: 'remote bind host must be a private Tailscale/LAN IPv4 address' }, 400);
        const configPatch: any = {};
        if (typeof patch.enabled === 'boolean') configPatch.enabled = patch.enabled;
        if (patch.bindMode) configPatch.bindMode = patch.bindMode;
        if (host !== undefined) configPatch.host = host;
        if (patch.port != null) configPatch.port = Number(patch.port);
        saveRemoteConfig(configPatch, remoteStore.configPath);
        await applyRemoteConfig(loadRemoteConfig(remoteStore.configPath));
        return jsonFor(req, res, { ok: true, ...remoteStatus() });
      }
      if (channel === 'local' && url.pathname === '/api/remote/pair' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        if (!remoteRunning || !remoteHost || !remotePort) return jsonFor(req, res, { error: 'remote bridge is not running' }, 409);
        const scopes = Array.isArray(patch.scopes) ? patch.scopes : undefined;
        const offer = remoteStore.createPairingOffer({ bindAddress: remoteHost, port: remotePort, scopes, deviceLabel: patch.label ?? patch.deviceLabel });
        return jsonFor(req, res, { ok: true, offer });
      }
      if (channel === 'local' && url.pathname === '/api/remote/revoke' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        if (patch.all === true) return jsonFor(req, res, { ok: true, revoked: remoteStore.revokeAll() });
        const revoked = typeof patch.id === 'string' ? remoteStore.revokeDevice(patch.id) : false;
        return jsonFor(req, res, { ok: revoked, revoked: revoked ? 1 : 0 }, revoked ? 200 : 404);
      }
      if (url.pathname === '/api/create-options') {
        const catalog = readModelCatalog();
        return jsonFor(req, res, { workspaces: discoverWorkspaces(), models: catalog.entries, policy: loadPolicy(), modelCatalogError: catalog.error ?? null });
      }
      if (url.pathname === '/api/turns') return jsonFor(req, res, { turns: turnRunner?.list() ?? [] });
      if (url.pathname === '/api/interactions') return jsonFor(req, res, { interactions: interactionBroker?.list(url.searchParams.get('session') ?? undefined) ?? [] });
      if (url.pathname === '/api/cloud-usage') return jsonFor(req, res, analyzeCloudUsageHistory(readQuotaHistory()));
      if (url.pathname === '/api/proofs') return jsonFor(req, res, await proofsReport());
      if (url.pathname === '/api/cloud') {
        if (req.method === 'POST') {
          const patch = await readJsonBody(req);
          const patchAt = patch.at ?? new Date().toISOString();
          const patchOrgId = typeof patch.orgId === 'string' && patch.orgId ? patch.orgId : null;
          const priorOrgId = typeof cloudSnapshot?.orgId === 'string' ? cloudSnapshot.orgId : null;
          const sameOrg = !patchOrgId || !priorOrgId || patchOrgId === priorOrgId;
          const sessions = Array.isArray(patch.sessions) ? patch.sessions : [];
          const hasFreshQuota = patch.quota != null;
          const hasFreshAutomations = patchOrgId != null && Array.isArray(patch.automations);
          cloudSnapshot = {
            quota: hasFreshQuota ? patch.quota : sameOrg ? cloudSnapshot?.quota ?? null : null,
            quotaAt: hasFreshQuota ? patchAt : sameOrg ? cloudSnapshot?.quotaAt ?? cloudSnapshot?.at : undefined,
            sessions,
            sessionsAt: patchAt,
            automations: hasFreshAutomations ? patch.automations : sameOrg ? cloudSnapshot?.automations ?? [] : [],
            automationsAt: hasFreshAutomations ? patchAt : sameOrg ? cloudSnapshot?.automationsAt ?? cloudSnapshot?.at : undefined,
            at: patchAt,
            source: hasFreshQuota || hasFreshAutomations ? patch.source ?? 'desktop-renderer' : cloudSnapshot?.source,
            orgId: patchOrgId ?? (sameOrg ? priorOrgId : null),
          };
          writeCloudSnapshot(cloudSnapshot);
          if (hasFreshQuota) recordQuotaSnapshot({ at: patchAt, orgId: cloudSnapshot.orgId, quota: patch.quota, sessions });
          publishSse('change', { kind: 'cloud' });
          return jsonFor(req, res, { ok: true });
        }
        return jsonFor(req, res, cloudSnapshot ?? { quota: null, sessions: [], at: null });
      }

      if (url.pathname === '/api/cloud-actions') {
        if (req.method === 'POST') {
          const patch = await readJsonBody(req);
          const automationId = String(patch.automationId ?? '');
          if (patch.kind !== 'automation-toggle') return jsonFor(req, res, { error: 'unsupported cloud action' }, 400);
          if (!/^auto-[0-9a-f]{32}$/.test(automationId)) return jsonFor(req, res, { error: 'invalid automationId' }, 400);
          if (typeof patch.enabled !== 'boolean') return jsonFor(req, res, { error: 'enabled must be boolean' }, 400);
          if (patch.confirmAutomationId !== automationId) return jsonFor(req, res, { error: 'confirmAutomationId must exactly match automationId' }, 400);
          const actions = readCloudActions();
          if (actions.some((a) => a.status === 'pending' && a.automationId === automationId)) return jsonFor(req, res, { error: 'automation already has a pending action' }, 409);
          const now = new Date().toISOString();
          const action: CloudAction = { id: `ca-${Date.now().toString(36)}`, kind: 'automation-toggle', automationId, enabled: patch.enabled, status: 'pending', createdAt: now, updatedAt: now };
          actions.push(action);
          writeCloudActions(actions);
          publishSse('change', { kind: 'cloud-actions' });
          return jsonFor(req, res, { ok: true, action });
        }
        return jsonFor(req, res, { actions: readCloudActions().slice().reverse() });
      }
      if (url.pathname === '/api/cloud-actions/pending') {
        return jsonFor(req, res, { actions: readCloudActions().filter((a) => a.status === 'pending') });
      }
      if (url.pathname === '/api/cloud-actions/complete' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        const status = patch.status === 'done' ? 'done' : 'failed';
        const action = completeCloudAction(String(patch.id ?? ''), status, patch.result, patch.error);
        if (!action) return jsonFor(req, res, { error: 'unknown action' }, 404);
        publishSse('change', { kind: 'cloud-actions' });
        return jsonFor(req, res, { ok: true, action });
      }

      if (url.pathname === '/api/ui-registry') {
        if (req.method === 'POST') {
          const patch = await readJsonBody(req);
          const kind = ['panels', 'pages', 'sessionActions'].includes(patch.kind) ? patch.kind : 'statusItems';
          let registry;
          if (patch.remove) {
            registry = { statusItems: [], panels: [], pages: [], ...readUiRegistry() } as any;
            registry[kind] = registry[kind].filter((old: any) => old.id !== patch.remove);
            writeFileSync(uiRegistryFile, JSON.stringify(registry, null, 2));
          } else registry = upsertUiItem(kind, patch.item ?? {});
          publishSse('change', { kind: 'ui-registry' });
          return jsonFor(req, res, { ok: true, registry: mergeMiddlewareUi(middleware) });
        }
        return jsonFor(req, res, { apiVersion: 1, registry: mergeMiddlewareUi(middleware) });
      }

      if (url.pathname === '/api/middleware') {
        if (req.method === 'POST') {
          const patch = await readJsonBody(req);
          if (patch.reload === true) {
            await middleware.load();
            publishSse('change', { kind: 'middleware' });
            return jsonFor(req, res, { ok: true, middleware: middleware.list() });
          }
          const id = String(patch.id ?? '');
          if (!id) return jsonFor(req, res, { error: 'missing id' }, 400);
          middleware.setEnabled(id, patch.enabled !== false);
          publishSse('change', { kind: 'middleware' });
          return jsonFor(req, res, { ok: true, middleware: middleware.list() });
        }
        await middleware.load();
        return jsonFor(req, res, { apiVersion: 1, directory: join(process.env.HOME ?? '', '.config', 'devinpp', 'middleware'), middleware: middleware.list(), uiStatusItems: readUiRegistry().statusItems ?? [] });
      }

      if (url.pathname === '/api/features') {
        if (req.method === 'POST') {
          const patch = await readJsonBody(req);
          const features = loadFeatures();
          for (const key of ['hud', 'rescueQueue', 'pluginManager', 'extensionHost', 'notifications', 'probeBeforeRescue', 'officialDaemon', 'autoWatch', 'autoResume', 'autoApproveSafeTools', 'pasteFix', 'cacheKeepalive', 'cloudOfficial']) {
            if (typeof patch[key] === 'boolean') features[key as keyof typeof features] = patch[key];
          }
          saveFeatures(features);
          publishSse('change', { kind: 'features' });
          return jsonFor(req, res, { ok: true, features });
        }
        return jsonFor(req, res, loadFeatures());
      }

      if (url.pathname === '/api/update') {
        if (req.method === 'POST') return jsonFor(req, res, await checkForUpdate(repoRoot, true));
        return jsonFor(req, res, await checkForUpdate(repoRoot));
      }
      if (url.pathname === '/api/notification-webhook') {
        if (req.method === 'GET') {
          const config = readWebhookConfig();
          return jsonFor(req, res, { configured: Boolean(config.url), kind: config.kind ?? 'generic', redactedUrl: redactWebhookUrl(config.url) });
        }
        if (req.method === 'POST') {
          try {
            const patch = await readJsonBody(req);
            if (patch.test === true) {
              const result = await sendWebhookNotification('Devin++ webhook 测试', '如果你收到这条消息，通知通道已经连通。', { key: 'manual-test', kind: 'test' });
              return jsonFor(req, res, result, result.sent ? 200 : 502);
            }
            const update: any = {};
            if (typeof patch.url === 'string' && patch.url.trim()) {
              const parsed = new URL(patch.url.trim());
              if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('webhook URL must be http(s)');
              update.url = patch.url.trim();
            }
            if (typeof patch.kind === 'string') {
              if (!['generic', 'slack', 'wecom', 'dingtalk', 'feishu'].includes(patch.kind)) throw new Error('unsupported webhook kind');
              update.kind = patch.kind;
            }
            if (patch.clear === true) update.url = '';
            const saved = saveWebhookConfig(update);
            return jsonFor(req, res, { ok: true, configured: Boolean(saved.url), kind: saved.kind ?? 'generic', redactedUrl: redactWebhookUrl(saved.url) });
          } catch (e) {
            const statusCode = Number((e as any)?.statusCode);
            return jsonFor(req, res, { error: e instanceof Error ? e.message : String(e) }, Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 600 ? statusCode : 400);
          }
        }
      }
      if (url.pathname === '/api/policy') {
        if (req.method === 'POST') {
          const patch = await readJsonBody(req);
          const policy = loadPolicy();
          if (patch.mode && ['off', 'warn', 'enforce'].includes(patch.mode)) policy.mode = patch.mode as PolicyMode;
          if (typeof patch.masterSwitch === 'boolean') policy.masterSwitch = patch.masterSwitch;
          if (typeof patch.requireStandardSpeed === 'boolean') policy.requireStandardSpeed = patch.requireStandardSpeed;
          let catalogValidated = false;
          if (Array.isArray(patch.allowedModels) && patch.allowedModels.every((m: unknown) => typeof m === 'string' && m.trim()) && patch.allowedModels.length) {
            const allowedModels = patch.allowedModels.map((m: string) => m.trim());
            const entries = readModelCatalog().entries;
            if (!entries.length) return jsonFor(req, res, { error: 'official model catalog unavailable; refusing to save unvalidated free-model policy' }, 503);
            catalogValidated = true;
            const matched: Array<ReturnType<typeof findModelCatalogEntry>> = allowedModels.map((model: string) => findModelCatalogEntry(entries, model));
            const paidOrUnknown = allowedModels.filter((_model: string, index: number) => matched[index]?.free !== true);
            if (paidOrUnknown.length) return jsonFor(req, res, { error: `allowed models must be exact official free models: ${paidOrUnknown.join(', ')}` }, 400);
            policy.allowedModels = matched.map((entry) => entry!.uid);
          }
          savePolicy(policy);
          publishSse('change', { kind: 'policy' });
          return jsonFor(req, res, { ok: true, policy, catalogValidated });
        }
        const catalog = readModelCatalog();
        return jsonFor(req, res, {
          ...loadPolicy(),
          officialFreeModels: catalog.entries.filter((entry) => entry.free).map((entry) => ({ uid: entry.uid, label: entry.label, contextTokens: entry.contextTokens })),
          modelCatalogError: catalog.error ?? null,
        });
      }

      if (url.pathname === '/api/bookmarks') {
        if (req.method === 'GET') {
          const sessionId = url.searchParams.get('session');
          const items = readBookmarks().filter((b) => !sessionId || b.sessionId === sessionId);
          return jsonFor(req, res, { items });
        }
        if (req.method === 'POST') {
          try {
            const patch = await readJsonBody(req);
            const sessionId = validApiSessionId(patch.sessionId);
            if (!sessionId) return jsonFor(req, res, { error: 'invalid sessionId' }, 400);
            const bookmark = addBookmark(sessionId, String(patch.note ?? ''), patch.messageId ? String(patch.messageId) : undefined);
            return jsonFor(req, res, { ok: true, bookmark });
          } catch (e) {
            const statusCode = Number((e as any)?.statusCode);
            return jsonFor(req, res, { error: e instanceof Error ? e.message : String(e) }, Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 600 ? statusCode : 400);
          }
        }
        if (req.method === 'DELETE') {
          const patch = await readJsonBody(req);
          return jsonFor(req, res, { ok: removeBookmark(String(patch.id ?? '')) });
        }
      }
      if (url.pathname === '/api/session/export') {
        const id = validApiSessionId(url.searchParams.get('session'));
        if (!id) return jsonFor(req, res, { error: 'invalid session' }, 400);
        if (req.method === 'POST') return jsonFor(req, res, { ok: true, exportPath: writeExport(id) });
        if ((url.searchParams.get('format') ?? 'json') === 'md') {
          const transcript = readSessionTranscript(localSessionsDbPath(), id, { limit: 500, includeThinking: true });
          if (!transcript) return jsonFor(req, res, { error: 'session transcript not found' }, 404);
          return attachment(res, renderTranscriptMarkdown(transcript), 'text/markdown; charset=utf-8', `${id}.md`);
        }
        return jsonFor(req, res, exportSession(id));
      }
      if (url.pathname === '/api/exports') return jsonFor(req, res, { exports: listExports() });

      if (url.pathname === '/api/session/unread' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        const sessionId = validApiSessionId(patch.sessionId);
        if (!sessionId) return jsonFor(req, res, { error: 'invalid sessionId' }, 400);
        if (typeof patch.unread !== 'boolean') return jsonFor(req, res, { error: 'unread must be boolean' }, 400);
        setSessionUnread(sessionId, patch.unread);
        publishSse('change', { kind: 'session-unread', sessionId });
        return jsonFor(req, res, { ok: true, sessionId, unread: patch.unread });
      }

      if (url.pathname === '/api/session/rename' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        const sessionId = validApiSessionId(patch.sessionId);
        if (!sessionId) return jsonFor(req, res, { error: 'invalid sessionId' }, 400);
        const title = String(patch.title ?? '').trim();
        if (!title) return jsonFor(req, res, { error: 'title must not be empty' }, 400);
        if (title.length > 160) return jsonFor(req, res, { error: 'title must be at most 160 characters' }, 400);
        const result = await (opts.renameSession ?? renameLocalSession)(sessionId, title);
        publishSse('change', { kind: 'session-rename', sessionId });
        return jsonFor(req, res, result);
      }

      if (url.pathname === '/api/session/delete' && req.method === 'POST') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const patch = await readJsonBody(req);
        const sessionId = validApiSessionId(patch.sessionId);
        if (!sessionId) return jsonFor(req, res, { error: 'invalid sessionId' }, 400);
        if (patch.confirm !== true && patch.confirmId !== sessionId) return jsonFor(req, res, { error: 'confirm must be true or confirmId must exactly match sessionId' }, 400);
        const watcherPid = await liveWatcherPid(sessionId);
        const lock = await liveAcpLock(sessionId);
        if (watcherPid || (lock && lock.ppid !== watcherPid)) return jsonFor(req, res, { error: 'session is still watched or locked; stop watchers/close Desktop first' }, 409);
        await middleware.beforeAction({ type: 'session/delete', sessionId });
        const exportPath = bestEffortSessionExport(sessionId);
        const result = await (opts.deleteSession ?? deleteLocalSession)(sessionId);
        clearSessionUnread(sessionId);
        publishSse('change', { kind: 'session-delete', sessionId });
        return jsonFor(req, res, { ...result, exportPath });
      }

      if (url.pathname === '/api/plugins') {
        if (req.method === 'POST') {
          const patch = await readJsonBody(req);
          let args;
          if (patch.action === 'update-all') args = ['update'];
          else if (patch.action === 'prune') args = ['prune'];
          else {
            const plugin = pluginCatalog.find((p) => p.id === patch.id);
            if (!plugin) return jsonFor(req, res, { error: 'unknown curated plugin' }, 404);
            args = patch.action === 'remove'
              ? ['remove', plugin.id, '--local', '--yes']
              : patch.action === 'update'
                ? ['update', plugin.id]
                : ['install', plugin.source, '--local', '--yes'];
          }
          const result = runDevinPlugins(args);
          return jsonFor(req, res, { ok: result.status === 0, stdout: result.stdout, stderr: result.stderr }, result.status === 0 ? 200 : 500);
        }
        try {
          const installed = installedPluginIds();
          return jsonFor(req, res, { plugins: pluginCatalog.map((p) => ({ ...p, installed: installed.has(p.id) })) });
        } catch (e) {
          return jsonFor(req, res, { error: e instanceof Error ? e.message : String(e), plugins: pluginCatalog.map((p) => ({ ...p, installed: null })) }, 500);
        }
      }

      if (url.pathname === '/api/official') {
        return jsonFor(req, res, await officialCapabilitiesAsync());
      }

      if (url.pathname === '/api/cache-keepalive' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        const id = validApiSessionId(patch.sessionId);
        if (!id) return jsonFor(req, res, { error: 'invalid sessionId' }, 400);
        const model = localSessionModel(id);
        const freeModel = freeLocalModel(readModelCatalog().entries, model);
        if (typeof patch.auto === 'boolean') {
          if (patch.auto && !freeModel) return jsonFor(req, res, { error: 'cache keepalive requires an observed free-model local session' }, 400);
          const keeperState = readCacheKeepaliveState(ledgerDir);
          keeperState.sessions = { ...(keeperState.sessions ?? {}), [id]: { ...(keeperState.sessions?.[id] ?? {}), auto: patch.auto } };
          writeCacheKeepaliveState(ledgerDir, keeperState);
          publishSse('change', { kind: 'cache-keepalive', sessionId: id });
          return jsonFor(req, res, { ok: true, sessionId: id, auto: patch.auto, boundary: 'experimental: automatic warming sends visible minimal prompts and consumes rate-limit capacity' });
        }
        if (!freeModel) return jsonFor(req, res, { error: 'cache keepalive requires an observed free-model local session' }, 400);
        const queuePath = join(ledgerDir, 'queue.json');
        const existing = readQueue(queuePath).filter((q) => q.sessionId === id && q.reason === 'cache-keepalive' && q.state === 'pending').at(-1);
        const item = existing ?? addQueueItem(queuePath, id, CACHE_KEEPALIVE_PROMPT, undefined, 5, 'cache-keepalive');
        publishSse('change', { kind: 'cache-keepalive', sessionId: id });
        return jsonFor(req, res, { ok: true, already: Boolean(existing), item, boundary: 'experimental: this sends one minimal visible prompt and may consume rate-limit capacity' });
      }

      if (url.pathname === '/api/interrupt' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        const id = validApiSessionId(patch.sessionId);
        if (!id) return jsonFor(req, res, { error: 'invalid sessionId' }, 400);
        const daemonOwned = turnRunner?.cancel(id) === true;
        if (!daemonOwned) await interruptActiveTurn(id, { cwd: sessionWorkingDirectory(id) });
        appendEvent(join(ledgerDir, `${id}.jsonl`), { type: 'interrupt_sent', at: new Date().toISOString(), sessionId: id, method: 'session/cancel', data: { reason: String(patch.reason ?? 'manual').slice(0, 200), daemonOwned } });
        publishSse('change', { kind: 'interrupt', sessionId: id });
        return jsonFor(req, res, { ok: true, sessionId: id, sent: true, daemonOwned, boundary: 'session/cancel is best-effort and does not refund consumed tokens' });
      }

      if (url.pathname === '/api/steer' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        const id = validApiSessionId(patch.sessionId);
        const text = String(patch.text ?? patch.prompt ?? '').trim();
        if (!id) return jsonFor(req, res, { error: 'invalid sessionId' }, 400);
        if (!text) return jsonFor(req, res, { error: 'missing text' }, 400);
        if (text.length > 4000) return jsonFor(req, res, { error: 'text too long' }, 400);
        const modelId = typeof patch.modelId === 'string' && patch.modelId.trim() ? patch.modelId.trim() : null;
        if ((patch.async === true || modelId) && turnRunner) {
          const turn = await turnRunner.startSteer({ sessionId: id, cwd: sessionWorkingDirectory(id), prompt: text, modelId, wait: patch.async !== true });
          publishSse('change', { kind: 'steer', sessionId: id });
          return jsonFor(req, res, { ok: true, turn }, patch.async === true ? 202 : 200);
        }
        const client = await connectAuthed({});
        try {
          const cwd = sessionWorkingDirectory(id);
          const session = await client.sessionLoad(id, cwd, []);
          await applyPolicy(client, id, session, loadPolicy(), { log: () => {} });
          const result = assertPromptCompleted(await client.prompt(id, text), 'steer prompt');
          appendEvent(join(ledgerDir, `${id}.jsonl`), { type: 'steer_sent', at: new Date().toISOString(), data: { text: text.slice(0, 500), stopReason: result.stopReason, outputTokens: result.usage?.outputTokens ?? null, userMessageId: result?._meta?.['cognition.ai/userMessageId'] ?? null } });
          publishSse('change', { kind: 'steer', sessionId: id });
          return jsonFor(req, res, { ok: true, result });
        } finally {
          await releaseSessionOwnership(client, id);
        }
      }

      if (url.pathname === '/api/ped/policy' && req.method === 'POST') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const patch = await readJsonBody(req);
        const policy = savePedPolicy(patch);
        publishSse('change', { kind: 'ped-policy' });
        return jsonFor(req, res, { ok: true, policy });
      }
      if (url.pathname === '/api/ped/gate' && req.method === 'POST') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const patch = await readJsonBody(req);
        if (patch.action === 'remove') {
          const id = String(patch.id ?? '');
          if (!removeFinishGate(id)) return jsonFor(req, res, { error: 'finish gate not found' }, 404);
          publishSse('change', { kind: 'ped-policy' });
          return jsonFor(req, res, { ok: true, removed: id, policy: loadPedPolicy() });
        }
        const scope = patch.scope === 'session' || patch.scope === 'cwd' ? patch.scope : null;
        const target = String(patch.target ?? '').trim();
        const command = String(patch.command ?? '').trim();
        if (!scope || !target || !command) return jsonFor(req, res, { error: 'finish gate requires scope, target, and command' }, 400);
        const gate = upsertFinishGate({
          scope,
          target,
          command,
          maxLoops: patch.maxLoops,
          timeoutSec: patch.timeoutSec,
          enabled: patch.enabled !== false,
        });
        publishSse('change', { kind: 'ped-policy' });
        return jsonFor(req, res, { ok: true, gate, policy: loadPedPolicy() });
      }
      if (url.pathname === '/api/ped/mission' && req.method === 'POST') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const patch = await readJsonBody(req);
        const sessionId = validApiSessionId(patch.sessionId);
        if (!sessionId) return jsonFor(req, res, { error: 'invalid sessionId' }, 400);
        const capsulePatch: { mission?: string | null; decisions?: string[]; doNotTouch?: string[]; projectDir?: string | null } = {};
        if (Object.hasOwn(patch, 'mission')) capsulePatch.mission = patch.mission;
        if (Array.isArray(patch.decisions)) capsulePatch.decisions = patch.decisions;
        if (Array.isArray(patch.doNotTouch)) capsulePatch.doNotTouch = patch.doNotTouch;
        if (Object.hasOwn(patch, 'projectDir')) capsulePatch.projectDir = patch.projectDir;
        const capsule = updateCapsuleMission(sessionId, capsulePatch);
        publishSse('change', { kind: 'ped-capsule', sessionId });
        return jsonFor(req, res, { ok: true, capsule });
      }
      if (url.pathname === '/api/chain/add' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        const sessionId = validApiSessionId(patch.sessionId);
        if (!sessionId) return jsonFor(req, res, { error: 'invalid sessionId' }, 400);
        const text = String(patch.text ?? patch.prompt ?? '').trim();
        if (!text) return jsonFor(req, res, { error: 'missing text' }, 400);
        if (text.length > 8000) return jsonFor(req, res, { error: 'text too long' }, 400);
        const item = addChainStep(join(ledgerDir, 'queue.json'), sessionId, text, {
          priority: patch.priority != null ? Number(patch.priority) : undefined,
          reason: typeof patch.reason === 'string' ? patch.reason : 'manual-chain',
        });
        publishSse('change', { kind: 'queue' });
        return jsonFor(req, res, { ok: true, item }, 201);
      }
      if (url.pathname === '/api/review/apply-fixes' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        if (!turnRunner) return jsonFor(req, res, { error: 'turn runner unavailable' }, 500);
        const reviewId = String(patch.reviewId ?? '');
        const report = reviewEngine?.get(reviewId) ?? readReviewReport(reviewId);
        if (!report) return jsonFor(req, res, { error: 'review not found' }, 404);
        const sessionId = validApiSessionId(String(patch.sessionId ?? report.sourceSessionId ?? ''));
        if (!sessionId) return jsonFor(req, res, { error: 'target session not found' }, 400);
        let cwd: string;
        try {
          cwd = validateWorkspacePath(report.cwd, discoverWorkspaces(), channel === 'local');
        } catch (error) {
          return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, 400);
        }
        const modelId = typeof patch.modelId === 'string' && patch.modelId.trim() ? patch.modelId.trim() : null;
        const turn = await turnRunner.startSteer({ sessionId, cwd, prompt: buildFixPromptFromReview(report), modelId, wait: patch.wait === true });
        publishSse('change', { kind: 'review-fixes', reviewId, sessionId });
        return jsonFor(req, res, { ok: true, turn }, patch.wait === true ? 200 : 202);
      }
      if (url.pathname === '/api/fleet/spawn' && req.method === 'POST') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const patch = await readJsonBody(req);
        if (!worktreeFleet) return jsonFor(req, res, { error: 'fleet unavailable' }, 500);
        const repoPath = String(patch.repoPath ?? '').trim();
        const prompt = String(patch.prompt ?? '').trim();
        if (!repoPath || !prompt) return jsonFor(req, res, { error: 'repoPath and prompt are required' }, 400);
        const run = await worktreeFleet.spawn({
          repoPath,
          name: typeof patch.name === 'string' ? patch.name : null,
          baseRef: typeof patch.baseRef === 'string' ? patch.baseRef : null,
          modelId: typeof patch.modelId === 'string' ? patch.modelId : null,
          prompt,
          verifyCommand: typeof patch.verifyCommand === 'string' ? patch.verifyCommand : null,
          wait: patch.async === false,
        });
        return jsonFor(req, res, { ok: true, run }, patch.async === false ? 200 : 202);
      }
      if (url.pathname === '/api/fleet/arena' && req.method === 'POST') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const patch = await readJsonBody(req);
        if (!worktreeFleet) return jsonFor(req, res, { error: 'fleet unavailable' }, 500);
        const repoPath = String(patch.repoPath ?? '').trim();
        const prompt = String(patch.prompt ?? '').trim();
        const models = Array.isArray(patch.models) ? patch.models.map((model: unknown) => String(model)) : [];
        if (!repoPath || !prompt || !models.length) return jsonFor(req, res, { error: 'repoPath, models, and prompt are required' }, 400);
        const result = await worktreeFleet.spawnArena({
          repoPath,
          name: typeof patch.name === 'string' ? patch.name : null,
          baseRef: typeof patch.baseRef === 'string' ? patch.baseRef : null,
          models,
          prompt,
          verifyCommand: typeof patch.verifyCommand === 'string' ? patch.verifyCommand : null,
          wait: patch.async === false,
        });
        return jsonFor(req, res, { ok: true, ...result }, patch.async === false ? 200 : 202);
      }
      if (url.pathname === '/api/fleet/verify' && req.method === 'POST') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const patch = await readJsonBody(req);
        if (!worktreeFleet) return jsonFor(req, res, { error: 'fleet unavailable' }, 500);
        const run = worktreeFleet.verify(String(patch.id ?? ''), typeof patch.command === 'string' ? patch.command : undefined);
        publishSse('change', { kind: 'fleet', run });
        return jsonFor(req, res, { ok: true, run });
      }
      if (url.pathname === '/api/fleet/remove' && req.method === 'POST') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const patch = await readJsonBody(req);
        if (!worktreeFleet) return jsonFor(req, res, { error: 'fleet unavailable' }, 500);
        const run = worktreeFleet.remove(String(patch.id ?? ''), { force: patch.force === true, deleteBranch: patch.deleteBranch === true });
        publishSse('change', { kind: 'fleet', run });
        return jsonFor(req, res, { ok: true, run });
      }
      if (url.pathname === '/api/hygiene/clean' && req.method === 'POST') {
        if (channel !== 'local') return jsonFor(req, res, { error: 'forbidden on remote bridge' }, 403);
        const patch = await readJsonBody(req);
        return jsonFor(req, res, cleanSafeArtifacts({
          cleanDeadLocks: patch.cleanDeadLocks !== false,
          cleanOldLogs: patch.cleanOldLogs !== false,
          logRetentionDays: patch.logRetentionDays,
          dryRun: patch.dryRun !== false,
        }));
      }
      if (url.pathname === '/api/session/create' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        if (!turnRunner) return jsonFor(req, res, { error: 'turn runner unavailable' }, 500);
        if (typeof patch.prompt !== 'string') return jsonFor(req, res, { error: 'prompt must be a string' }, 400);
        const prompt = patch.prompt;
        if (!prompt.trim()) return jsonFor(req, res, { error: 'missing prompt' }, 400);
        if (prompt.length > 8000) return jsonFor(req, res, { error: 'prompt too long' }, 400);
        let cwd: string;
        try {
          cwd = validateWorkspacePath(String(patch.cwd ?? ''), discoverWorkspaces(), channel === 'local');
        } catch (error) {
          return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, 400);
        }
        const modelId = typeof patch.modelId === 'string' && patch.modelId.trim() ? patch.modelId.trim() : null;
        const turn = await turnRunner.startCreate({ cwd, prompt, modelId, wait: patch.async === false });
        publishSse('change', { kind: 'session-create', sessionId: turn.sessionId });
        return jsonFor(req, res, { ok: true, turn }, patch.async === false ? 200 : 202);
      }
      if (url.pathname === '/api/review' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        if (!reviewEngine) return jsonFor(req, res, { error: 'review engine unavailable' }, 500);
        const kind = patch.kind == null || patch.kind === 'review' ? 'review' : patch.kind === 'codemap' ? 'codemap' : null;
        if (!kind) return jsonFor(req, res, { error: 'kind must be review or codemap' }, 400);
        let cwd: string;
        try {
          cwd = validateWorkspacePath(String(patch.cwd ?? ''), discoverWorkspaces(), channel === 'local');
        } catch (error) {
          return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, 400);
        }
        const report = await reviewEngine.start({
          cwd,
          kind,
          baseRef: typeof patch.baseRef === 'string' ? patch.baseRef : null,
          focus: typeof patch.focus === 'string' ? patch.focus : null,
          sourceSessionId: typeof patch.sourceSessionId === 'string' ? patch.sourceSessionId : null,
          modelId: typeof patch.modelId === 'string' && patch.modelId.trim() ? patch.modelId.trim() : null,
          stagedOnly: patch.stagedOnly === true,
          wait: patch.wait === true,
        });
        publishSse('change', { kind: 'review', report });
        return jsonFor(req, res, { ok: true, report }, patch.wait === true ? 200 : 202);
      }
      if (url.pathname === '/api/session/handoff' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        if (!turnRunner) return jsonFor(req, res, { error: 'turn runner unavailable' }, 500);
        const sessionId = validApiSessionId(String(patch.sessionId ?? ''));
        if (!sessionId) return jsonFor(req, res, { error: 'invalid session' }, 400);
        const local = (await localStateViaWorker(localSessionsDbPath(), Math.floor(Date.now() / 1000))).locals.find((row) => row.id === sessionId) ?? null;
        const rawCwd = typeof patch.cwd === 'string' && patch.cwd.trim() ? patch.cwd : local?.working_directory;
        if (typeof rawCwd !== 'string' || !rawCwd.trim()) return jsonFor(req, res, { error: 'session workspace not found' }, 404);
        let cwd: string;
        try {
          cwd = validateWorkspacePath(rawCwd, discoverWorkspaces(), channel === 'local');
        } catch (error) {
          return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, 400);
        }
        const transcript = readSessionTranscript(localSessionsDbPath(), sessionId, { limit: 12 });
        const recentMessages = (transcript?.messages ?? []).map((message) => ({ role: message.role, text: message.text })).filter((message) => message.text.trim());
        const prompt = buildFreshHandoffPrompt({
          sessionId,
          cwd,
          capsule: readCapsule(sessionId),
          recentMessages,
          verifyCommand: typeof patch.verifyCommand === 'string' ? patch.verifyCommand : null,
          extraNote: typeof patch.extraNote === 'string' ? patch.extraNote : null,
        });
        const modelId = typeof patch.modelId === 'string' && patch.modelId.trim() ? patch.modelId.trim() : null;
        const turn = await turnRunner.startCreate({ cwd, prompt, modelId, wait: patch.wait === true });
        publishSse('change', { kind: 'session-handoff', sessionId: turn.sessionId, sourceSessionId: sessionId });
        return jsonFor(req, res, { ok: true, turn, handoff: { sourceSessionId: sessionId, promptChars: prompt.length } }, patch.wait === true ? 200 : 202);
      }
      if (url.pathname === '/api/interactions/respond' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        const id = typeof patch.id === 'string' ? patch.id : '';
        if (!/^inter_[a-f0-9]{24}$/.test(id)) return jsonFor(req, res, { error: 'invalid interaction id' }, 400);
        if (!interactionBroker) return jsonFor(req, res, { error: 'interaction broker unavailable' }, 500);
        try {
          const result = interactionBroker.respond(id, { action: patch.action, content: patch.content, decision: patch.decision });
          if (!result) return jsonFor(req, res, { error: 'interaction unknown or already resolved' }, 404);
          publishSse('change', { kind: 'interaction-responded', interaction: result });
          return jsonFor(req, res, { ok: true, result });
        } catch (error) {
          return jsonFor(req, res, { error: error instanceof Error ? error.message : String(error) }, 400);
        }
      }
      if (url.pathname === '/api/priority' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        const id = validApiSessionId(patch.sessionId);
        if (!id) return jsonFor(req, res, { error: 'invalid sessionId' }, 400);
        const priority = setSessionPriority(id, patch.priority);
        const queuePath = join(ledgerDir, 'queue.json');
        const items = readQueue(queuePath);
        let changed = false;
        for (const item of items) {
          if (item.sessionId === id && item.state === 'pending') {
            item.priority = priority;
            changed = true;
          }
        }
        if (changed) writeQueue(queuePath, items);
        publishSse('change', { kind: 'priority', sessionId: id, priority });
        return jsonFor(req, res, { ok: true, sessionId: id, priority, priorities: readSessionPriorities() });
      }

      if (url.pathname === '/api/queue') {
        const queuePath = join(ledgerDir, 'queue.json');
        if (req.method === 'POST') {
          const patch = await readJsonBody(req);
          const sessionId = validApiSessionId(patch.sessionId);
          if (!sessionId) return jsonFor(req, res, { error: 'invalid sessionId' }, 400);
          const priority = patch.priority != null ? Number(patch.priority) : sessionPriority(sessionId);
          const text = String(patch.text || recoveryPrompt('interrupted or stalled turn'));
          if (text.length > 8000) return jsonFor(req, res, { error: 'text too long' }, 400);
          const beforeQueueIds = new Set(readQueue(queuePath).map((item) => item.id));
          const item = addQueueItem(queuePath, sessionId, text, patch.dueAt ? String(patch.dueAt) : undefined, priority, patch.reason ? String(patch.reason) : 'manual');
          if (!beforeQueueIds.has(item.id)) diagEvent('rescue.queued', { queueItemId: item.id, sessionId, reason: item.reason ?? 'manual' });
          publishSse('change', { kind: 'queue' });
          return jsonFor(req, res, { ok: true, item });
        }
        return jsonFor(req, res, { items: readQueue(queuePath) });
      }

      if (url.pathname === '/api/queue/cancel' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        const selector: { id?: string; sessionId?: string; all?: boolean } = {};
        if (typeof patch.id === 'string' && patch.id.trim()) selector.id = patch.id.trim();
        if (typeof patch.sessionId === 'string' && patch.sessionId.trim()) {
          const sessionId = validApiSessionId(patch.sessionId);
          if (!sessionId) return jsonFor(req, res, { error: 'invalid sessionId' }, 400);
          selector.sessionId = sessionId;
        }
        if (patch.all === true) selector.all = true;
        if (Object.keys(selector).length !== 1) return jsonFor(req, res, { error: 'provide exactly one of id, sessionId, or all=true' }, 400);
        const queuePath = join(ledgerDir, 'queue.json');
        const cancelled = cancelQueueItems(queuePath, selector);
        if (cancelled.length) publishSse('change', { kind: 'queue' });
        return jsonFor(req, res, { ok: cancelled.length > 0, cancelled: cancelled.length, items: cancelled }, cancelled.length || !selector.id ? 200 : 404);
      }

      if (url.pathname === '/api/queue/dispatch' && req.method === 'POST') {
        const patch = await readJsonBody(req);
        const id = validApiSessionId(patch.sessionId);
        if (!id) return jsonFor(req, res, { error: 'invalid sessionId' }, 400);
        const queuePath = join(ledgerDir, 'queue.json');
        try {
          const started = await startQueueDispatch(id, queuePath);
          return jsonFor(req, res, { ok: true, already: started.already, pending: !started.already, item: started.item });
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          return jsonFor(req, res, { error: message }, message === 'no pending queue item' ? 404 : 409);
        }
      }

      if (url.pathname === '/api/desktop-rate-limit' && req.method === 'POST') {
        try {
          const patch = await readJsonBody(req);
          const resetMs = Date.parse(String(patch.resetAt || ''));
          if (!Number.isFinite(resetMs) || resetMs <= Date.now() || resetMs > Date.now() + 24 * 60 * 60 * 1000) {
            return jsonFor(req, res, { error: 'resetAt must be a future timestamp within 24 hours' }, 400);
          }
          const resetAtIso = new Date(resetMs).toISOString();
          const probe = recordDesktopRateLimit(ledgerDir, { resetAt: resetAtIso, evidence: patch.text });
          const queuePath = join(ledgerDir, 'queue.json');
          const items = readQueue(queuePath);
          let rescheduled = 0;
          for (const item of items) {
            if (item.state !== 'pending') continue;
            const dueMs = Date.parse(item.dueAt ?? '') || 0;
            if (dueMs < resetMs) {
              item.dueAt = resetAtIso;
              rescheduled += 1;
            }
          }
          if (rescheduled) writeQueue(queuePath, items);
          const current = await state().catch(() => null);
          const targets = desktopRateLimitRecoveryTargets({
            sessionId: validApiSessionId(patch.sessionId),
            sessionUuid: typeof patch.sessionUuid === 'string' ? patch.sessionUuid : null,
            cloudSessions: cloudSnapshot?.sessions,
            locals: current ? current.locals : null,
            pendingSessionIds: new Set(items.filter((q) => q.state === 'pending').map((q) => q.sessionId)),
          });
          const evidence = String(patch.text ?? '').slice(0, 160);
          const reason = 'free-model rate limit reported by Devin Desktop' + (evidence ? `: ${evidence}` : '');
          const beforeQueueIds = new Set(readQueue(queuePath).map((item) => item.id));
          const created = queueDesktopRateLimitRecovery(queuePath, targets, reason, resetAtIso);
          for (const item of readQueue(queuePath)) {
            if (!beforeQueueIds.has(item.id)) diagEvent('rescue.queued', { queueItemId: item.id, sessionId: item.sessionId, reason: item.reason ?? 'desktop-cooldown' });
          }
          publishSse('change', { kind: 'desktop-rate-limit' });
          return jsonFor(req, res, { ok: true, probe, rescheduled, created, queued: targets });
        } catch (e) {
          const statusCode = Number((e as any)?.statusCode);
          return jsonFor(req, res, { error: e instanceof Error ? e.message : String(e) }, Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 600 ? statusCode : 400);
        }
      }
      if (url.pathname === '/api/probe') {
        if (req.method === 'POST') {
          const patch = await readJsonBody(req);
          if (patch.confirm !== true) return jsonFor(req, res, { error: 'confirm must be true; probe sends one minimal free-model prompt' }, 400);
          const probe = await runRateLimitProbeExclusive({ ledgerDir, cwd: repoRoot });
          diagEvent('probe.result', { state: probe.state, source: 'manual' });
          publishSse('change', { kind: 'probe' });
          return jsonFor(req, res, { ok: true, probe });
        }
        return jsonFor(req, res, { probe: decorateProbeState(readProbeState(ledgerDir)) });
      }

      if (url.pathname === '/api/events/stream') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        res.write('event: hello\ndata: {"ok":true}\n\n');
        sseClients.add(res);
        const heartbeat = setInterval(() => {
          try { res.write(': heartbeat\n\n'); } catch { clearInterval(heartbeat); sseClients.delete(res); }
        }, 15_000);
        req.on('close', () => { clearInterval(heartbeat); sseClients.delete(res); });
        return;
      }

      if (url.pathname === '/api/events') {
        const rawId = url.searchParams.get('session') ?? '';
        const id = rawId ? validApiSessionId(rawId) : '';
        if (rawId && !id) return jsonFor(req, res, { error: 'invalid session' }, 400);
        const path = join(ledgerDir, `${id}.jsonl`);
        if (!existsSync(path)) return jsonFor(req, res, { events: [] });
        return jsonFor(req, res, { events: readEvents(path).slice(-40) });
      }
      if (url.pathname === '/api/watch' && req.method === 'POST') {
        const id = validApiSessionId(url.searchParams.get('session'));
        if (!id) return jsonFor(req, res, { error: 'invalid session' }, 400);
        if ((await liveWatcherPid(id)) !== null) return jsonFor(req, res, { ok: true, already: true });
        const started = await spawnWatcher(id, url.searchParams.get('force') === '1');
        const child = started.child!;
        const logPath = started.logPath!;
        for (let i = 0; i < 40; i++) {
          if (existsSync(logPath) && readFileSync(logPath, 'utf8').includes(`watching ${id}`)) {
            publishSse('change', { kind: 'watch', sessionId: id });
            return jsonFor(req, res, { ok: true });
          }
          if (child.exitCode !== null || child.signalCode !== null) {
            const tail = existsSync(logPath) ? readFileSync(logPath, 'utf8').trim().split('\n').at(-1) : '';
            return jsonFor(req, res, { error: tail || 'watch exited before attaching' }, 500);
          }
          await sleep(200);
        }
        return jsonFor(req, res, { ok: true, pending: true });
      }
      if (url.pathname === '/api/unwatch' && req.method === 'POST') {
        const id = validApiSessionId(url.searchParams.get('session'));
        if (!id) return jsonFor(req, res, { error: 'invalid session' }, 400);
        const child = watchers.get(id);
        child?.kill();
        const pid = await liveWatcherPid(id);
        if (pid && pid !== child?.pid) {
          try { process.kill(pid); } catch {
          }
        }
        watchers.delete(id);
        try { unlinkSync(watchPidPath(id)); } catch {
        }
        publishSse('change', { kind: 'unwatch', sessionId: id });
        return jsonFor(req, res, { ok: true });
      }
      jsonFor(req, res, { error: 'not found' }, 404);
    } catch (e) {
      const statusCode = Number((e as any)?.statusCode);
      jsonFor(req, res, { error: e instanceof Error ? e.message : String(e) }, Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 600 ? statusCode : 500);
    }
  };
  const server = createServer((req, res) => { void handleRequest(req, res, 'local'); });
  const initialRemoteConfig = loadRemoteConfig(remoteStore.configPath);
  if (initialRemoteConfig.enabled) void applyRemoteConfig(initialRemoteConfig);
  const cdpPort = Number(process.env.DEVINPP_CDP_PORT ?? 9222);
  const injector = new CdpInjector(cdpPort, async () => ({ ...(await state() as object), localWriteToken: LOCAL_WRITE_TOKEN }));
  activeInjector = injector;
  injector.start();

  const liveActiveTurnsCount = () => {
    const turnCount = (turnRunner?.list() ?? []).filter((turn) => ['starting', 'running', 'awaiting_input'].includes(turn.status)).length;
    let hookCount = 0;
    for (const hook of readLiveHookStatuses().values()) {
      if (['starting', 'working', 'waiting_question', 'waiting_permission'].includes(hook.state)) hookCount += 1;
    }
    return Math.max(turnCount, hookCount);
  };

  let latestRuntimeHealth: RuntimeHealthReport | null = null;
  let launchdStatusCache = { at: 0, installed: false, running: false };
  let launchdRefreshing = false;
  let runtimeHealthInFlight: Promise<void> | null = null;
  const autoTakeoverExplicitlyEnabled = process.env.DEVINPP_ENABLE_AUTO_TAKEOVER === '1';
  const nonDefaultCdp = process.env.DEVINPP_CDP_PORT != null && process.env.DEVINPP_CDP_PORT !== '9222';
  const autoTakeoverAllowed = process.env.DEVINPP_DISABLE_AUTO_TAKEOVER !== '1' && (!nonDefaultCdp || autoTakeoverExplicitlyEnabled);
  const autoTakeover = new AutoTakeoverController({
    enabled: loadFeatures().autoTakeover === true,
    onTakeover: async () => {
      if (shuttingDown) return { ok: false, error: 'daemon shutting down' };
      const result = await launchOrMountDesktop({
        port: cdpPort,
        restartIfUnattached: true,
        force: false,
        activeTurnsCount: 0,
        onCdpReady: async () => { await injector.tick(); },
      });
      return { ok: result.ok, error: result.ok ? undefined : result.message };
    },
  });

  sharedAutoTakeover = autoTakeover;
  async function refreshRuntimeHealth() {
    if (runtimeHealthInFlight) return runtimeHealthInFlight;
    const tracked = refreshRuntimeHealthInner().finally(() => {
      if (runtimeHealthInFlight === tracked) runtimeHealthInFlight = null;
    });
    runtimeHealthInFlight = tracked;
    return tracked;
  }

  const detectWakeGap = createWakeDetector();
  async function refreshRuntimeHealthInner() {
    try {
      const wakeGapMs = detectWakeGap(Date.now(), performance.now());
      const [snapshot, cdpReachable] = await Promise.all([getProcessSnapshot(), isCdpUp(cdpPort)]);
      if (launchdStatusCache.at === 0) {
        try {
          const status = await serviceStatusAsync();
          launchdStatusCache = { at: Date.now(), installed: status.installed, running: status.running };
        } catch {
        }
      } else if (Date.now() - launchdStatusCache.at > 30_000 && !launchdRefreshing) {
        launchdRefreshing = true;
        void serviceStatusAsync()
          .then((status) => { launchdStatusCache = { at: Date.now(), installed: status.installed, running: status.running }; })
          .catch(() => {})
          .finally(() => { launchdRefreshing = false; });
      }
      const activeTurnsCount = liveActiveTurnsCount();
      const daemonStatus: 'running' | 'degraded' = maxLagMs > 2000 || (launchdStatusCache.installed && !launchdStatusCache.running) ? 'degraded' : 'running';
      latestRuntimeHealth = assessRuntimeHealth({
        entries: snapshot.entries,
        cdpPort,
        cdpReachable,
        injectorState: injector.state,
        injectorError: injector.lastError ?? null,
        activeTurnsCount,
        appInstalled: existsSync('/Applications/Devin.app'),
        daemon: {
          status: daemonStatus,
          pid: process.pid,
          port: PORT,
          address: `http://127.0.0.1:${PORT}`,
          uptimeSec: Math.max(0, Math.floor((Date.now() - bootMs) / 1000)),
          eventLoopLagMs: Math.round(latestLagMs * 100) / 100,
          maxEventLoopLagMs: Math.round(maxLagMs * 100) / 100,
          launchdInstalled: launchdStatusCache.installed,
          launchdRunning: launchdStatusCache.running,
        },
      });
      sharedRuntimeHealth = latestRuntimeHealth;
      if (autoTakeoverAllowed && !shuttingDown && autoTakeover.getState().enabled) {
        void autoTakeover.observe({
          appRunning: latestRuntimeHealth.devinApp.status === 'running_attached' || latestRuntimeHealth.devinApp.status === 'running_unattached',
          pid: latestRuntimeHealth.devinApp.pid,
          lstart: latestRuntimeHealth.devinApp.lstart,
          cdpReachable,
          injectorState: injector.state,
          activeTurnsCount,
          wakeGapMs,
        }).catch((e) => console.error(`auto-takeover observe failed: ${e instanceof Error ? e.message : String(e)}`));
      }
    } catch (e) {
      console.error(`runtime health refresh failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const runtimeHealthTicker = setInterval(() => { void refreshRuntimeHealth(); }, 4000);
  runtimeHealthTicker.unref();
  void refreshRuntimeHealth();
  const notifyScanMs = Math.max(1_000, Number(process.env.DEVINPP_NOTIFY_SCAN_MS ?? 15_000));
  let notificationScanning = false;
  const notificationScanner = setInterval(() => {
    if (notificationScanning) return;
    notificationScanning = true;
    void scanNotifications()
      .catch((e) => console.error(`notification scan failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => { notificationScanning = false; });
  }, notifyScanMs);
  notificationScanner.unref();
  let continuityScanning = false;
  const continuityScanner = setInterval(() => {
    if (continuityScanning) return;
    continuityScanning = true;
    void scanAutoContinuity()
      .catch((e) => console.error(`auto-continuity scan failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => { continuityScanning = false; });
  }, Math.max(2_000, Number(process.env.DEVINPP_CONTINUITY_SCAN_MS ?? 10_000)));
  continuityScanner.unref();
  let cacheKeepaliveScanning = false;
  const cacheKeepaliveScanner = setInterval(() => {
    if (cacheKeepaliveScanning) return;
    cacheKeepaliveScanning = true;
    void scanCacheKeepalive()
      .catch((e) => console.error(`cache-keepalive scan failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => { cacheKeepaliveScanning = false; });
  }, Math.max(5_000, Number(process.env.DEVINPP_CACHE_KEEPALIVE_SCAN_MS ?? 30_000)));
  cacheKeepaliveScanner.unref();
  let officialCloudScanning = false;
  const officialCloudScanner = setInterval(() => {
    if (officialCloudScanning) return;
    officialCloudScanning = true;
    void scanOfficialCloud()
      .catch((e) => console.error(`official-cloud scan failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => { officialCloudScanning = false; });
  }, Math.max(30_000, Number(process.env.DEVINPP_CLOUD_OFFICIAL_SCAN_MS ?? 120_000)));
  officialCloudScanner.unref();
  void scanOfficialCloud().catch((e) => console.error(`official-cloud scan failed: ${e instanceof Error ? e.message : String(e)}`));
  let middlewareTicking = false;
  const middlewareTicker = setInterval(() => {
    if (!loadFeatures().extensionHost || middlewareTicking) return;
    middlewareTicking = true;
    void middleware.tick()
      .catch((e) => console.error(`middleware tick failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => { middlewareTicking = false; });
  }, Math.max(5_000, Number(process.env.DEVINPP_MIDDLEWARE_TICK_MS ?? 30_000)));
  middlewareTicker.unref();
  const rescueScanMs = Math.max(200, Number(process.env.DEVINPP_RESCUE_SCAN_MS ?? 10_000));
  let probeInFlight = false;
  const chainItemReady = (item: ReturnType<typeof nextDispatchableChainItem>) => {
    if (!item) return false;
    if (turnRunner?.list().some((turn) => turn.sessionId === item.sessionId && ['starting', 'running', 'awaiting_input'].includes(turn.status))) return false;
    const hook = readLiveHookStatuses().get(item.sessionId);
    if (hook && ['starting', 'working', 'waiting_question', 'waiting_permission'].includes(hook.state)) return false;
    if (hook?.gateStatus && ['blocked', 'circuit_broken'].includes(String(hook.gateStatus.status))) return false;
    return true;
  };
  const chooseAutoDispatchItem = (items: ReturnType<typeof readQueue>) => {
    const chain = nextDispatchableChainItem(items);
    if (chainItemReady(chain)) return chain;
    return nextDispatchableQueueItem(items);
  };
  const rescueScheduler = setInterval(() => {
    void (async () => {
      const psSnap = await getProcessSnapshot();
      if (await anyLiveDispatch(psSnap)) return;
    const queuePath = join(ledgerDir, 'queue.json');
    const item = chooseAutoDispatchItem(readQueue(queuePath));
    if (item && !probeInFlight) {
      probeInFlight = true;
      void (async () => {
        try {
          const cachedProbe = reusableProbeBackoff() ?? reusableProbeAvailability();
          const probeBeforeRescue = loadFeatures().probeBeforeRescue;
          const probe = probeBeforeRescue
            ? cachedProbe ?? await runRateLimitProbeExclusive({ ledgerDir, cwd: repoRoot })
            : { state: 'available' as const };
          if (probeBeforeRescue && !cachedProbe) diagEvent('probe.result', { state: probe.state, source: 'auto' });
          if (probe.state === 'limited') {
            updateQueueItem(queuePath, item.id, { dueAt: probe.nextProbeAt ?? probeBackoffAt(probe) });
            console.error(`auto-rescue probe still rate-limited; rescheduled ${item.id}`);
            return;
          }
          if (probe.state === 'error') {
            updateQueueItem(queuePath, item.id, { dueAt: probe.nextProbeAt ?? probeBackoffAt(probe, 5 * 60_000) });
            console.error(`auto-rescue probe failed; rescheduled ${item.id}: ${probe.error}`);
            return;
          }
          const currentItem = chooseAutoDispatchItem(readQueue(queuePath));
          if (currentItem) await startQueueDispatch(currentItem.sessionId, queuePath);
        } catch (e) { console.error(`auto-rescue dispatch failed for ${item.sessionId}: ${e instanceof Error ? e.message : String(e)}`); }
        finally { probeInFlight = false; }
      })();
    }
    })().catch((e) => console.error(`auto-rescue scan failed: ${e instanceof Error ? e.message : String(e)}`));
  }, rescueScanMs);
  rescueScheduler.unref();
  void refreshLiveSessions();
  void localStateViaWorker(localSessionsDbPath(), Math.floor(Date.now() / 1000)).catch(() => {});
  server.on('close', () => {
    const cleanupStep = (step: string, fn: () => unknown) => {
      try { fn(); } catch (error) {
        diagEvent('daemon.cleanup-step-error', { step, message: diagError(error) });
      }
    };
    cleanupStep('lagSampler', () => clearInterval(lagSampler));
    cleanupStep('notificationScanner', () => clearInterval(notificationScanner));
    cleanupStep('continuityScanner', () => clearInterval(continuityScanner));
    cleanupStep('cacheKeepaliveScanner', () => clearInterval(cacheKeepaliveScanner));
    cleanupStep('officialCloudScanner', () => clearInterval(officialCloudScanner));
    cleanupStep('middlewareTicker', () => clearInterval(middlewareTicker));
    cleanupStep('rescueScheduler', () => clearInterval(rescueScheduler));
    cleanupStep('runtimeHealthTicker', () => clearInterval(runtimeHealthTicker));
    cleanupStep('injector.stop', () => injector.stop());
    cleanupStep('sse-clients', () => {
      for (const client of sseClients) {
        try { client.end(); } catch {
        }
      }
      sseClients.clear();
    });
    cleanupStep('db-worker', () => terminateDbWorker());
    cleanupStep('remote-server', () => { void stopRemoteServer(); });
    cleanupStep('cloud-forwards', () => stopAllCloudForwards());
  });
  let bridgeWarmTimer: ReturnType<typeof setTimeout> | null = null;
  server.on('close', () => {
    if (bridgeWarmTimer) clearTimeout(bridgeWarmTimer);
  });
  const daemonInfoPath = join(ledgerDir, 'daemon.json');
  let wroteDaemonInfo = false;
  server.on('error', (error: NodeJS.ErrnoException) => {
    diagEvent('daemon.listen-error', { port: PORT, code: error.code ?? 'unknown', message: diagError(error) });
    if (error?.code !== 'EADDRINUSE') {
      console.error(`[${new Date().toISOString()}] devinpp daemon: listen failed: ${error?.message ?? String(error)}`);
      process.exit(1);
      return;
    }
    void (async () => {
      let identity: { service?: unknown; repoRoot?: unknown } | null = null;
      let answered = false;
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/api/identity`, { signal: AbortSignal.timeout(1500) });
        answered = true;
        if (res.ok) identity = await res.json().catch(() => null) as typeof identity;
      } catch {
      }
      const kind = portSquatterKind(answered ? (identity ?? {}) : null, repoRoot);
      const owners = portOwners(PORT).map((owner) => `${owner.command || 'process'}(pid ${owner.pid})`).join(', ');
      console.error(`[${new Date().toISOString()}] devinpp daemon: port ${PORT} already in use by ${kind === 'own' ? 'our own devinpp daemon' : `${kind} listener${owners ? ` (${owners})` : ''}`}; exiting 0 so launchd does not churn${kind === 'own' ? '' : ' — free the port or set DEVINPP_PORT, then devinpp start'}`);
      process.exit(0);
    })();
  });
  const shutdownWatchdogMs = Math.max(1_000, Number(process.env.DEVINPP_SHUTDOWN_WATCHDOG_MS ?? 10_000));
  let shuttingDown = false;
  const onShutdownSignal = (signal: 'SIGTERM' | 'SIGINT') => {
    if (shuttingDown) return;
    shuttingDown = true;
    diagEvent('daemon.shutdown-requested', { signal });
    let cleanupComplete = false;
    // codex++ #2611: if any cleanup step hangs, force-exit instead of
    // lingering as a half-dead process; the watchdog is cleared on success.
    const watchdog = setTimeout(() => {
      diagEvent('daemon.shutdown-watchdog-forced', { signal, cleanupComplete });
      process.exit(1);
    }, shutdownWatchdogMs);
    watchdog.unref();
    const finish = () => {
      cleanupComplete = true;
      clearTimeout(watchdog);
      diagEvent('daemon.shutdown-complete', { signal });
      process.exit(0);
    };
    // drain long-lived connections first so server.close() can complete
    try {
      for (const client of sseClients) {
        try { client.end(); } catch {
        }
      }
      sseClients.clear();
    } catch (error) {
      diagEvent('daemon.cleanup-step-error', { step: 'sse-clients', message: diagError(error) });
    }
    try { server.closeIdleConnections?.(); } catch (error) {
      diagEvent('daemon.cleanup-step-error', { step: 'closeIdleConnections', message: diagError(error) });
    }
    try {
      server.close((error?: Error) => {
        if (error) diagEvent('daemon.cleanup-step-error', { step: 'server.close', message: diagError(error) });
        finish();
      });
    } catch (error) {
      diagEvent('daemon.cleanup-step-error', { step: 'server.close', message: diagError(error) });
      finish();
    }
  };
  process.on('SIGTERM', () => onShutdownSignal('SIGTERM'));
  process.on('SIGINT', () => onShutdownSignal('SIGINT'));
  server.listen(PORT, '127.0.0.1', () => {
    try {
      mkdirSync(ledgerDir, { recursive: true });
      const tmp = `${daemonInfoPath}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ pid: process.pid, port: PORT, repoRoot, version: packageVersion, startedAt }));
      renameSync(tmp, daemonInfoPath);
      wroteDaemonInfo = true;
    } catch (error) {
      console.error(`[${new Date().toISOString()}] devinpp daemon: failed to write daemon.json: ${error instanceof Error ? error.message : String(error)}`);
    }
    diagEvent('daemon.listen', { port: PORT });
    console.log(`[${new Date().toISOString()}] devinpp daemon: http://127.0.0.1:${PORT} (cdp injector: ${injector.state})`);
    bridgeWarmTimer = setTimeout(() => {
      try { warmCliBridgeSnapshot(); } catch {
      }
    }, 1200);
    bridgeWarmTimer.unref?.();
  });
  server.on('close', () => {
    if (wroteDaemonInfo) {
      wroteDaemonInfo = false;
      try { unlinkSync(daemonInfoPath); } catch {
      }
    }
  });
  return server;
}
