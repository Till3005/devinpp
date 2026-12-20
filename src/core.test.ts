import assert from 'node:assert/strict';
import test from 'node:test';
import { detectCooldown } from './detectors.ts';
import { stoppedStats, usageFrom } from './events.ts';
import { readEvents, replayTranscript } from './ledger.ts';
import { HUD_PAYLOAD, RATE_LIMIT_NOTIFICATION_PARSER, buildExpression, buildDeltaExpression, compactHudState, HUD_RUNTIME_VERSION, findWorkbenchTarget, CdpInjector } from './injector.ts';
import { AcpClient } from './acp-client.ts';
import { assessBurnPressure, assessLocalSession } from './session-state.ts';
import { applyPolicy, DEFAULT_POLICY } from './policy.ts';
import { aggregateUsageEvents, aggregateUsageEventsByModel, mergeDailyUsage } from './usage.ts';
import { analyzePassiveMessages, readPassiveMetrics, readRecentBurnMetrics } from './passive-metrics.ts';
import { readLocalSessions, resolveRepoIdentity } from './local-sessions.ts';
import { buildProofs } from './proofs.ts';
import { expandPromptTemplate, expandPromptPreset, upsertPromptPreset, listPromptPresets, deletePromptPreset, resetPromptPreset } from './prompt-presets.ts';
import { createTask, listTasks, updateTask, deleteTask, formatTaskPrompt } from './task-board.ts';
import { readDevinConfig, updateDevinConfig, discoverDevinBinaries, readCliBridgeSnapshot, resetCliBridgeCacheForTest, peekCliBridgeSnapshot, warmCliBridgeSnapshot } from './cli-bridge.ts';
import { MiddlewareHost, DEVINPLUS_API_VERSION } from './middleware.ts';
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { connect as netConnect } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { addChainStep, addQueueItem, cancelQueueItems, cancelledItemBlocksAutoRescue, connectAuthed, deleteLocalSession, loadSessionTakingOwnership, nextDispatchableChainItem, nextDispatchableQueueItem, readQueue, renameLocalSession, unattendedPermissionOutcome, writeQueue } from './actions.ts';
import { addBookmark, readBookmarks, removeBookmark } from './bookmarks.ts';
import { lifecycleNotificationCandidates, readWebhookConfig, redactWebhookUrl, saveWebhookConfig, sendWebhookNotification } from './notify.ts';
import { createServer } from 'node:http';
import { probeBackoffAt, probeFreshness, recordDesktopRateLimit, runRateLimitProbe, runRateLimitProbeExclusive, writeProbeState } from './probe.ts';
import { parseResetAtFromText } from './reset-time.ts';
import { findModelCatalogEntry, officialModelFree, parseModelCatalog, parseModelCatalogJson, readModelCatalog } from './model-catalog.ts';
import { compareRescueQueueItems, sortRescueQueue } from './priority.ts';
import { compactionFailed, compactionTerminal } from './context-guard.ts';
import { desktopRateLimitRecoveryTargets, officialCloudHistorySnapshot, queueDesktopRateLimitRecovery, recordWatchLock, riskNotificationKey, watchLockBackoffMs, watchLockUntil } from './serve.ts';
import { parseLaunchctlPid, parseLsofPortOwners, stopUnmanagedDaemonPortOwners } from './service.ts';
import { CACHE_KEEPALIVE_PROMPT, cacheKeepaliveDue } from './cache-keeper.ts';
import { analyzeCloudUsageHistory } from './cloud-usage.ts';
import { fetchOfficialCloudSnapshot } from './cloud-official.ts';
import { parseInstalledPluginIds } from './plugins.ts';
import { mapHookEventToState, readLiveHookStatuses, recordHookPayload } from './live-hooks.ts';
import { readSessionTranscript, sanitizeFtsQuery, searchSessions } from './history.ts';
import { percentile, readLocalAnalytics } from './analytics.ts';
import { renderTranscriptMarkdown, renderUsageCsv, renderUsageMarkdown } from './export.ts';
import { discoverWorkspaces, validateWorkspacePath } from './workspaces.ts';
import { InteractionBroker, mapPermissionDecisions, parseElicitationRequest, validateElicitationResponse } from './interaction.ts';
import { TurnRunner } from './turn-runner.ts';
import { DEFAULT_FEATURES, updateDevinppConfig } from './features.ts';
import { encodeQr, renderQrSvg, renderQrTerminal } from './qr.ts';
import { classifyPrivateIpv4, isAllowedBindAddress, RemoteBridgeStore, requiredRemoteScope } from './remote-bridge.ts';
import { DEFAULT_PED_POLICY, findMatchingFinishGate, loadPedPolicy, removeFinishGate, savePedPolicy, upsertFinishGate } from './ped-policy.ts';
import { appendShieldAudit, buildFreshHandoffPrompt, detectDoomLoop, evaluateFinishGate, evaluateSafetyShield, listCapsules, processHookEvent, readCapsule, readShieldAudit, updateCapsuleMission, writeCapsule, type SessionCapsule, type ToolTraceEntry } from './ped-runtime.ts';
import { buildFixPromptFromReview, buildReviewPrompt, listReviewReports, readReviewReport, ReviewEngine, summarizeReviewSeverity } from './review-engine.ts';
import { fleetDir, fleetWorktreesRoot, inspectWorktreeDiff, readWorktreePatch, resolveGitRepoRoot, runWorktreeVerify, WorktreeFleet, type FleetRun } from './worktree-fleet.ts';
import { auditDevinStorage, cleanSafeArtifacts, devinPlansRoot, devinShareRoot, findSessionPlans, listMemoryVault, listPlanVault, readMemoryVaultFile, readPlanVaultFile } from './hygiene.ts';
import { auditDesktopHealth, auditDevinLogs, auditDevinProcesses, auditDevinSkills, auditSessionSecrets, cleanBrokenSkillSymlinks } from './diagnostics.ts';
import { clearSessionUnread, readUnreadMap, setSessionUnread, unreadStatePath } from './unread.ts';
import { getProcessSnapshot, parsePsTable, resetProcessSnapshotCache } from './process-table.ts';
import { resetDbTaskCache } from './db-tasks.ts';
import { officialCapabilities, officialCapabilitiesAsync } from './official.ts';
import { findDevinDesktopMainProcess, assessRuntimeHealth } from './runtime-health.ts';
import { DiagnosticsLog, normalizeDiagnosticsClientEvent, tailDiagnosticsEntries } from './diagnostics-log.ts';
import { selectMacosLaunchAction } from './desktop.ts';
import { AutoTakeoverController, CONSECUTIVE_FAILS_BEFORE_TAKEOVER, createWakeDetector, MAX_RESTARTS_PER_HOUR, WAKE_GRACE_MS } from './auto-takeover.ts';
import { servicePlist } from './service.ts';
import type { DevinProcessEntry, LogForensicsReport, ProcessHealthReport, SecretAuditReport, SecretExposureMatch, SkillCleanupResult, SkillProviderHealth, SkillsHealthReport } from './diagnostics.ts';

const fakeDevinBin = fileURLToPath(new URL('../fixtures/fake-acp-cooldown.mjs', import.meta.url));

let nextPort = 20_000 + (process.pid % 20_000);
function testPort() {
  nextPort += 1;
  return String(nextPort);
}

// Daemon children trap SIGTERM for graceful shutdown, so a bare kill() races
// their final ledger writes; wait for exit before removing their directories.
async function killAndWait(child: ReturnType<typeof spawn>) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 15_000))]);
}

function enableOfficialDaemon(home: string) {
  const dir = join(home, '.config', 'devinpp');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ features: { officialDaemon: true } }));
}

function killPidFile(path: string) {
  try {
    const pid = Number(readFileSync(path, 'utf8').trim());
    if (Number.isInteger(pid) && pid > 0) process.kill(pid, 'SIGTERM');
  } catch {
  }
}

test('spike fixture exposes usage and turn stats', () => {
  const events = replayTranscript('fixtures/spike-session.jsonl');
  const usage = events.filter((e) => e.type === 'usage').map(usageFrom).at(-1);
  assert.equal(usage?.used, 16532);
  assert.equal(usage?.size, 262000);
  assert.equal(usage?.cachedReadTokens, 4841);
  const stop = events.filter((e) => e.type === 'agent_stopped').map(stoppedStats).at(-1);
  assert.equal(stop?.modelLabel, 'SWE-2 High');
  assert.equal(stop?.ttftMs, 3705);
  assert.equal(stop?.tokensPerSec, 2500);
});

test('usage updates prefer uncached response dimensions over total input metadata', () => {
  const usage = usageFrom({
    type: 'usage',
    at: new Date(0).toISOString(),
    data: {
      used: 100,
      size: 262000,
      _meta: {
        'cognition.ai/inputTokens': 21754,
        'cognition.ai/outputTokens': 516,
        'cognition.ai/cachedReadTokens': 9984,
        'cognition.ai/responseDimensions': [
          { uid: 'input_tokens', kind: { CumulativeMetric: { value: 11770 } } },
          { uid: 'output_tokens', kind: { CumulativeMetric: { value: 516 } } },
          { uid: 'cached_input_tokens', kind: { CumulativeMetric: { value: 9984 } } },
        ],
      },
    },
  });
  assert.equal(usage.inputTokens, 11770);
  assert.equal(usage.outputTokens, 516);
  assert.equal(usage.cachedReadTokens, 9984);
});

test('session risk uses official free classification instead of swe prefix matching', () => {
  const base = { lastRole: 'assistant', lastNodeAt: 100, nowSec: 1000, watching: false, lockAlive: false, tokens: 1000 };
  assert.equal(assessLocalSession({ ...base, model: 'swe-2-high-lightning', modelFree: false }).risks.includes('非免费模型'), true);
  assert.equal(assessLocalSession({ ...base, model: 'swe-2-1-flash-high', modelFree: true }).risks.includes('非免费模型'), false);
});

test('cooldown fixture triggers detector', () => {
  const events = replayTranscript('fixtures/cooldown-session.jsonl');
  const alerts = detectCooldown(events);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].kind, 'cooldown');
  assert.equal(alerts[0].evidence.resetSeconds, 3420);
  assert.match(alerts[0].message, /57m/);
});

test('agent stopped dimensions expose cached input tokens', () => {
  const stop = stoppedStats({
    type: 'agent_stopped',
    at: new Date(0).toISOString(),
    data: { cause: 'complete', stats: { responseDimensions: [{ uid: 'cached_input_tokens', kind: { value: 123 } }] } },
  });
  assert.equal(stop.cachedInputTokens, 123);
});

test('official model catalog parser identifies free models exactly', () => {
  const entries = parseModelCatalog(`SWE-2 (swe-2)
  aliases: swe
  swe-2-high                                                                 SWE-2 High  [262K context, Free]
  swe-2-high-lightning                                                       SWE-2 High Ultrafast  [262K context, $1 / 1M Input · $0.1 / 1M Cached input · $5 / 1M Output]

GPT-6 Sol (gpt-6-sol)
  gpt-6-sol-high                                                             GPT-6 Sol High Thinking  [1M context, $2 / 1M Input · $0.2 / 1M Cached input · $10 / 1M Output]
`);
  assert.equal(entries.length, 3);
  assert.equal(findModelCatalogEntry(entries, 'swe-2-high')?.free, true);
  assert.equal(findModelCatalogEntry(entries, 'SWE-2 High')?.contextTokens, 262000);
  assert.equal(findModelCatalogEntry(entries, 'swe-2-high-lightning')?.free, false);
  assert.equal(officialModelFree(entries, 'swe'), null);
  assert.equal(officialModelFree(entries, 'gpt-6-sol-high'), false);
});

test('official model catalog parser invariants hold across generated spacing noise', () => {
  for (let seed = 0; seed < 40; seed++) {
    const gap = (n: number) => ' '.repeat(2 + ((seed + n) % 4));
    const free = seed % 2 === 0;
    const contextK = 32 + seed;
    const text = [
      'SWE (swe)',
      '  aliases: swe, swe2',
      `  swe-2-1${gap(0)}SWE-2.1${gap(1)}[${contextK}K context${free ? ', Free' : ''}]`,
      seed % 3 === 0 ? '  aliases: repeated noise' : '',
      `  swe-21${gap(2)}SWE-21${gap(3)}[1K context]`,
    ].join('\n');
    const entries = parseModelCatalog(text);
    assert.deepEqual(entries.map((entry) => entry.uid), ['swe-2-1', 'swe-21']);
    assert.equal(entries[0].label, 'SWE-2.1');
    assert.equal(entries[0].contextTokens, contextK * 1000);
    assert.equal(entries[0].free, free);
    assert.equal(entries[1].free, false);
    assert.equal(officialModelFree(entries, 'swe-2-1'), free);
    assert.equal(officialModelFree(entries, 'swe-21'), false);
  }
});

test('official model catalog matching does not collapse punctuation-distinct ids', () => {
  const entries = [
    { uid: 'swe-2-1', label: 'SWE-2.1', contextTokens: 262000, free: true },
    { uid: 'swe-21', label: 'SWE-21', contextTokens: 1000, free: false },
  ];
  assert.equal(officialModelFree(entries, 'swe-2-1'), true);
  assert.equal(officialModelFree(entries, 'swe-21'), false);
  assert.equal(officialModelFree(entries, 'SWE-2.1'), true);
});

test('model catalog cache is keyed by the selected executable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-model-bin-'));
  const writeBin = (name: string, uid: string) => {
    const file = join(dir, name);
    writeFileSync(file, `#!/usr/bin/env node
console.log(\`SWE (swe)\n  ${uid}  ${uid} label  [1K context, Free]\n\`);
`, { mode: 0o755 });
    return file;
  };
  const first = writeBin('devin-a', 'free-a');
  const second = writeBin('devin-b', 'free-b');
  assert.equal(readModelCatalog({ bin: first }).entries[0]?.uid, 'free-a');
  assert.equal(readModelCatalog({ bin: second }).entries[0]?.uid, 'free-b');
});

test('live official model catalog parses the installed CLI output', (t) => {
  const catalog = readModelCatalog();
  if (!catalog.entries.length) {
    t.skip(`official Devin CLI unavailable: ${catalog.error ?? 'no catalog entries'}`);
    return;
  }
  assert.equal(catalog.error, undefined);
  assert.equal(catalog.entries.length > 100, true);
  assert.equal(officialModelFree(catalog.entries, 'swe-2-high'), true);
  assert.equal(officialModelFree(catalog.entries, 'SWE-2 High'), true);
  assert.equal(officialModelFree(catalog.entries, 'swe-2-high-lightning'), false);
});

test('active local sessions expose confirmed forced takeover action', () => {
  assert.match(HUD_PAYLOAD, /接管/);
  assert.match(HUD_PAYLOAD, /确认中断/);
  assert.match(HUD_PAYLOAD, /当前回合会被取消/);
  assert.match(HUD_PAYLOAD, /force=1&session=/);
  assert.match(HUD_PAYLOAD, /api\/watch/);
});

test('CDP target selection never falls back to arbitrary browser pages', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify([{ type: 'page', url: 'https://evil.example', webSocketDebuggerUrl: 'ws://evil' }]), { status: 200 });
  try {
    assert.equal(await findWorkbenchTarget(9222), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('desktop and web stop controls stay visible for externally locked active sessions', () => {
  assert.match(HUD_PAYLOAD, /lockOwner === 'external'/);
  assert.ok(HUD_PAYLOAD.indexOf("canInterruptLocal(l) && l.lockOwner === 'external'") < HUD_PAYLOAD.indexOf("status === 'needs_rescue'"));
  const ui = readFileSync(join(process.cwd(), 'src', 'ui', 'index.html'), 'utf8');
  assert.match(ui, /local\?\.lockOwner === 'external'/);
  assert.match(ui, /item\.lockOwner === 'external'/);
});

test('cloud sidebar extraction prefers structured accessible status over duplicated animation text', () => {
  assert.match(HUD_PAYLOAD, /sidebar-menu-button-two-line-content/);
  assert.match(HUD_PAYLOAD, /:scope > div:first-child \.truncate/);
  assert.match(HUD_PAYLOAD, /\.sr-only/);
  assert.match(HUD_PAYLOAD, /\.ds-shine-overlay/);
  assert.match(HUD_PAYLOAD, /title: r\.title \|\| p\.title/);
  assert.match(HUD_PAYLOAD, /sidebarStatus: r\.status \|\| p\.status/);
  assert.ok(HUD_PAYLOAD.includes("replace(/\\s+/g, ' ')"));
  assert.ok(!HUD_PAYLOAD.includes("replace(/s+/g, ' ')"));
});

test('desktop hud exposes local model usage without weakening read boundaries', () => {
  assert.match(HUD_PAYLOAD, /api\/usage/);
  assert.match(HUD_PAYLOAD, /__devinppLocalUsage/);
  assert.match(HUD_PAYLOAD, /24h本地模型调用级观测 token/);
  assert.match(HUD_PAYLOAD, /24h本地无模型调用/);
  assert.match(HUD_PAYLOAD, /localReadInit\(\)/);
  assert.match(HUD_PAYLOAD, /usageRows = .*filter\(\(row\) => row && Number\(row\.input/);
  assert.ok(HUD_PAYLOAD.includes('调用\\ninput'));
  assert.ok(HUD_PAYLOAD.includes('devinpp-dock'), 'native dock replaces the legacy strip');
  assert.ok(!HUD_PAYLOAD.includes('devinpp-status-strip'), 'legacy 18-pill status strip is gone');
});

test('desktop floating hud surfaces use the liquid glass recipe with a solid fallback', () => {
  assert.match(HUD_PAYLOAD, /CSS\.supports\('backdrop-filter', 'blur\(1px\)'\)/);
  assert.match(HUD_PAYLOAD, /prefers-reduced-transparency/);
  assert.match(HUD_PAYLOAD, /blur\(16px\) saturate\(170%\)/);
  assert.match(HUD_PAYLOAD, /--dpp-glass-bg:rgba\(20,20,22,0\.55\)/);
  assert.match(HUD_PAYLOAD, /inset 0 1px 0 rgba\(255,255,255,0\.12\)/);
  assert.match(HUD_PAYLOAD, /--dpp-glass-text-shadow:0 0\.5px 2px rgba\(0,0,0,0\.32\)/);
  assert.match(HUD_PAYLOAD, /--dpp-inset-card:rgba\(0,0,0,0\.22\)/);
  // fallback path keeps the legacy opaque surface and no blur
  assert.match(HUD_PAYLOAD, /--dpp-glass-bg:var\(--dpp-surface\)/);
  assert.match(HUD_PAYLOAD, /--dpp-glass-blur:none/);
  // spec motion is gated on no-preference so reduced motion locks every scale
  assert.match(HUD_PAYLOAD, /prefers-reduced-motion: no-preference/);
  assert.match(HUD_PAYLOAD, /transform:scale\(1\.01\)/);
  assert.match(HUD_PAYLOAD, /transform:scale\(\.985\)/);
});

test('desktop queue cancellation uses confirmation and the injected write token', () => {
  assert.match(HUD_PAYLOAD, /取消/);
  assert.match(HUD_PAYLOAD, /确认取消/);
  assert.match(HUD_PAYLOAD, /api\/queue\/cancel/);
  assert.match(HUD_PAYLOAD, /x-devinpp-token/);
  assert.match(HUD_PAYLOAD, /armedNow\(\)/);
  assert.match(HUD_PAYLOAD, /已发送给模型的 prompt 无法撤回/);
  assert.match(HUD_PAYLOAD, /续跑准备中/);
  assert.match(HUD_PAYLOAD, /localWriteInit/);
  assert.match(HUD_PAYLOAD, /localReadInit/);
});

test('forced close uses the protocol force metadata without inventing load params', async () => {
  const original = AcpClient.prototype.request;
  const calls: Array<{ method: string; params: unknown }> = [];
  AcpClient.prototype.request = function request(method: string, params?: unknown) {
    calls.push({ method, params });
    return Promise.resolve({});
  };
  try {
    const client = Object.create(AcpClient.prototype) as AcpClient;
    await client.closeSession('session-x', { force: true });
    await client.sessionLoad('session-x', '/tmp/repo', []);
  } finally {
    AcpClient.prototype.request = original;
  }
  assert.deepEqual(calls, [
    { method: 'session/close', params: { sessionId: 'session-x', _meta: { 'cognition.ai/force': true } } },
    { method: 'session/load', params: { sessionId: 'session-x', cwd: '/tmp/repo', mcpServers: [] } },
  ]);
});

test('local session state model separates active uncertainty from rescue need', () => {
  const active = assessLocalSession({ lastRole: 'user', lastNodeAt: 970, nowSec: 1000, watching: false, lockAlive: true, model: 'swe-2-high', modelFree: true, tokens: 1000 });
  assert.equal(active.status, 'possibly_active');
  assert.equal(active.confidence, 'inferred');

  const rescue = assessLocalSession({ lastRole: 'user', lastNodeAt: 100, nowSec: 1000, watching: true, lockAlive: true, model: 'swe-2-high', modelFree: true, tokens: 1000 });
  assert.equal(rescue.status, 'needs_rescue');
  assert.equal(rescue.label, '未完成回合');

  const idle = assessLocalSession({ lastRole: 'assistant', lastNodeAt: 100, nowSec: 1000, watching: false, lockAlive: false, model: 'swe-2-high', modelFree: true, tokens: 1000 });
  assert.equal(idle.status, 'idle');
});

test('local session state model treats alerts as observed rescue evidence and cost risks separately', () => {
  const cooldown = assessLocalSession({ lastRole: 'assistant', lastNodeAt: 100, nowSec: 1000, watching: false, lockAlive: false, alerts: [{ kind: 'cooldown', at: new Date(990_000).toISOString(), resetSeconds: 60 }], model: 'swe-2-high', modelFree: true, tokens: 1000 });
  assert.equal(cooldown.status, 'needs_rescue');
  assert.equal(cooldown.confidence, 'observed');

  const staleCooldown = assessLocalSession({ lastRole: 'assistant', lastNodeAt: 100, nowSec: 1000, watching: false, lockAlive: false, alerts: [{ kind: 'cooldown', at: new Date(100_000).toISOString(), resetSeconds: 60 }], model: 'swe-2-high', modelFree: true, tokens: 1000 });
  assert.equal(staleCooldown.status, 'idle');

  const risk = assessLocalSession({ lastRole: 'assistant', lastNodeAt: 100, nowSec: 1000, watching: false, lockAlive: false, model: 'paid-model', modelFree: false, tokens: 220000, contextWindow: 262000 });
  assert.equal(risk.status, 'at_risk');
  assert.deepEqual(risk.risks, ['非免费模型', '上下文超过 80%']);
});

const freePolicyCatalog = [{ uid: 'swe-2-high', label: 'SWE-2 High', contextTokens: 262000, free: true }];

test('cost guard enforcement refreshes the official catalog instead of trusting a stale cache', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-model-state-'));
  const state = join(dir, 'state');
  const bin = join(dir, 'devin-mutable');
  writeFileSync(bin, `#!/bin/sh
if [ "$(cat '${state}')" = free ]; then
  printf '%s\n' 'SWE (swe)' '  free-x  Free X  [1K context, Free]'
else
  printf '%s\n' 'SWE (swe)' '  free-x  Free X  [1K context]'
fi
`, { mode: 0o755 });
  const current: Record<string, string> = { model: 'paid-model', speed: 'fast' };
  let writes = 0;
  const client = {
    async setConfigOption(_sessionId: string, configId: string, value: string) {
      writes += 1;
      current[configId] = value;
      return { configOptions: Object.entries(current).map(([id, currentValue]) => ({ id, currentValue })) };
    },
  };
  const policy = { ...DEFAULT_POLICY, mode: 'enforce' as const, allowedModels: ['free-x'] };
  writeFileSync(state, 'free');
  const first = await applyPolicy(client, 's1', { configOptions: [] }, policy, { log: () => {}, catalogBin: bin });
  assert.equal(first.model, 'free-x');
  const firstWrites = writes;
  writeFileSync(state, 'paid');
  await assert.rejects(
    applyPolicy(client, 's1', { configOptions: [] }, policy, { log: () => {}, catalogBin: bin }),
    /no allowlisted model is currently official free/,
  );
  assert.equal(writes, firstWrites);
});

test('cost guard enforce rewrites unsafe or missing model config before prompting', async () => {
  const writes: Array<[string, string, string]> = [];
  const current: Record<string, string> = { model: 'paid-model', speed: 'fast' };
  const client = {
    async setConfigOption(sessionId: string, configId: string, value: string) {
      writes.push([sessionId, configId, value]);
      current[configId] = value;
      return { configOptions: Object.entries(current).map(([id, currentValue]) => ({ id, currentValue })) };
    },
  };
  const result = await applyPolicy(client, 's1', { configOptions: [
    { id: 'model', currentValue: 'paid-model' },
    { id: 'speed', currentValue: 'fast' },
  ] }, { ...DEFAULT_POLICY, mode: 'enforce' }, { log: () => {}, catalogBin: fakeDevinBin });
  assert.deepEqual(writes, [['s1', 'model', 'swe-2-high'], ['s1', 'speed', 'standard']]);
  assert.deepEqual(result, { model: 'swe-2-high', speed: 'standard' });
});

test('cost guard enforce rejects allowlisted models that are no longer official free', async () => {
  let writes = 0;
  const client = { async setConfigOption() { writes += 1; return { configOptions: [] }; } };
  await assert.rejects(
    applyPolicy(client, 's1', { configOptions: [] }, { ...DEFAULT_POLICY, mode: 'enforce' }, {
      log: () => {},
      catalogEntries: [{ uid: 'swe-2-high', label: 'SWE-2 High', contextTokens: 262000, free: false }],
    }),
    /no allowlisted model is currently official free/,
  );
  assert.equal(writes, 0);
});

test('cost guard enforce fails closed when final config cannot be verified', async () => {
  const client = {
    async setConfigOption() {
      return { configOptions: [{ id: 'model', currentValue: 'paid-model' }] };
    },
  };
  await assert.rejects(
    applyPolicy(client, 's1', { configOptions: [] }, { ...DEFAULT_POLICY, mode: 'enforce' }, { log: () => {}, catalogEntries: freePolicyCatalog }),
    /unable to verify free-safe model/,
  );
});

test('cost guard warn detects but does not mutate unsafe config', async () => {
  let writes = 0;
  const warnings: string[] = [];
  const client = {
    async setConfigOption() {
      writes += 1;
      return { configOptions: [] };
    },
  };
  const result = await applyPolicy(client, 's1', { configOptions: [
    { id: 'model', currentValue: 'paid-model' },
    { id: 'speed', currentValue: 'fast' },
  ] }, { ...DEFAULT_POLICY, mode: 'warn' }, { log: (msg) => warnings.push(msg), catalogEntries: freePolicyCatalog });
  assert.equal(writes, 0);
  assert.equal(result.model, 'paid-model');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /paid-model/);
});

test('usage aggregation sums only unique observed stopped turns', () => {
  const stop = (at: string) => ({
    type: 'agent_stopped' as const,
    at,
    sessionId: 's',
    method: '_cognition.ai/agent_stopped',
    data: { cause: 'complete', stats: { requestId: 'r1', inputTokens: 100, outputTokens: 10, ttftMs: 1000, tokensPerSec: 10, totalTimeMs: 2000, modelLabel: 'SWE-2 High', responseDimensions: [{ uid: 'cached_input_tokens', kind: { value: 80 } }] } },
  });
  const usage = aggregateUsageEvents([
    stop('2026-12-01T01:00:00Z'),
    stop('2026-12-01T01:00:01Z'),
    { type: 'usage', at: '2026-12-01T01:00:02Z', sessionId: 's', method: 'session/update', data: { used: 110, size: 262000, _meta: { 'cognition.ai/inputTokens': 100, 'cognition.ai/outputTokens': 10, 'cognition.ai/totalAcuCost': 0, 'cognition.ai/totalCreditCost': 0 } } },
  ]);
  assert.equal(usage.turns, 1);
  assert.equal(usage.duplicateStopsIgnored, 1);
  assert.equal(usage.input, 100);
  assert.equal(usage.output, 10);
  assert.equal(usage.cache, 80);
  assert.equal(usage.avgTps, 10);
  assert.equal(usage.days['2026-12-01'].turns, 1);
  assert.deepEqual(usage.cost, { acu: 0, credit: 0 });
});

test('usage attribution separates turns across model switches', () => {
  const stop = (requestId: string, modelLabel: string, inputTokens: number) => ({
    type: 'agent_stopped' as const,
    at: '2026-12-01T01:00:00Z',
    sessionId: 's',
    method: '_cognition.ai/agent_stopped',
    data: { cause: 'complete', stats: { requestId, inputTokens, outputTokens: 10, modelLabel, responseDimensions: [{ uid: 'cached_input_tokens', kind: { value: 5 } }, { uid: 'agent_messages', kind: { value: inputTokens === 100 ? 3 : 1 } }] } },
  });
  const rows = aggregateUsageEventsByModel([
    stop('paid-turn', 'Paid Model', 100),
    stop('free-turn', 'SWE-2 High', 40),
  ]);
  assert.deepEqual(rows, [
    { model: 'Paid Model', turns: 3, input: 100, output: 10, cache: 5 },
    { model: 'SWE-2 High', turns: 1, input: 40, output: 10, cache: 5 },
  ]);
});

test('usage aggregation uses cumulative response dimensions for token totals without inflating tps', () => {
  const dimension = (uid: string, value: number) => ({ uid, kind: { type: 'cumulativeMetric', value } });
  const multi = {
    type: 'agent_stopped' as const,
    at: '2026-12-01T01:00:00Z',
    sessionId: 's',
    method: '_cognition.ai/agent_stopped',
    data: {
      cause: 'complete',
      stats: {
        requestId: 'multi',
        inputTokens: 23716,
        outputTokens: 103,
        ttftMs: 563,
        tokensPerSec: 109,
        totalTimeMs: 1504,
        modelLabel: 'SWE-2 High',
        responseDimensions: [dimension('input_tokens', 23395), dimension('output_tokens', 999), dimension('cached_input_tokens', 162048)],
      },
    },
  };
  const simple = {
    type: 'agent_stopped' as const,
    at: '2026-12-01T01:01:00Z',
    sessionId: 's',
    method: '_cognition.ai/agent_stopped',
    data: { cause: 'complete', stats: { requestId: 'simple', inputTokens: 50, outputTokens: 30, tokensPerSec: 60, responseDimensions: [] } },
  };
  const usage = aggregateUsageEvents([multi, simple]);
  assert.equal(usage.input, 23445);
  assert.equal(usage.output, 1029);
  assert.equal(usage.cache, 162048);
  assert.equal(Math.round(Number(usage.avgTps)), 92);
});

test('usage aggregation reports output-weighted average TPS', () => {
  const stop = (requestId: string, outputTokens: number, tokensPerSec: number) => ({
    type: 'agent_stopped' as const,
    at: '2026-12-01T01:00:00Z',
    sessionId: 's',
    method: '_cognition.ai/agent_stopped',
    data: { cause: 'complete', stats: { requestId, inputTokens: 100, outputTokens, ttftMs: 1000, tokensPerSec, totalTimeMs: 2000, modelLabel: 'SWE-2 High', responseDimensions: [] } },
  });
  const usage = aggregateUsageEvents([stop('r1', 10, 10), stop('r2', 30, 60)]);
  assert.equal(Math.round(Number(usage.avgTps)), 27);
});

test('usage aggregation marks event logs without stopped turns as incomplete coverage', () => {
  const usage = aggregateUsageEvents([{ type: 'usage', at: '2026-12-01T01:00:02Z', sessionId: 's', method: 'session/update', data: { used: 110, size: 262000, _meta: {} } }]);
  assert.equal(usage.turns, 0);
  assert.equal(usage.incompleteCoverage, true);
  assert.deepEqual(mergeDailyUsage([{ days: usage.days }]), {});
});

test('passive sqlite metrics dedupe branches and measure compaction continuation', () => {
  const assistant = (nodeId: number, messageId: string, inputTokens: number, outputTokens: number, tokensPerSec: number, summarizedFrom: number | null = null) => ({
    node_id: nodeId,
    created_at: nodeId,
    valid: 1,
    message_id: messageId,
    role: 'assistant',
    finish_reason: 'stop',
    metrics: JSON.stringify({ input_tokens: inputTokens, context_input_tokens: inputTokens, output_tokens: outputTokens, tokens_per_sec: tokensPerSec }),
    summarized_from: summarizedFrom,
    num_tokens_preceding: inputTokens,
  });
  const rows = [
    assistant(10, 'a1', 180000, 10, 10),
    assistant(11, 'a1', 180000, 10, 10),
    assistant(12, 'a2', 180100, 30, 60),
    assistant(13, 'summary', 5000, 100, 50, 12),
    assistant(14, 'post', 60000, 20, 20),
  ];
  const metrics = analyzePassiveMessages(rows);
  assert.equal(metrics.compactionRounds, 1);
  assert.equal(metrics.preCompactionTokens, 180100);
  assert.equal(metrics.postCompactionTokens, 60000);
  assert.equal(metrics.reclaimedTokens, 120100);
  assert.equal(metrics.postCompactionCompleteTurns, 1);
  assert.equal(metrics.assistantTurns, 3);
  assert(metrics.avgTps && metrics.avgTps > 0);
});

test('passive sqlite metrics expose exact recent token velocity', () => {
  const nowSec = 1_000_000;
  const assistant = (nodeId: number, at: number, messageId: string, inputTokens: number, outputTokens: number, cacheReadTokens = 0, cacheCreationTokens = 0) => ({
    node_id: nodeId,
    created_at: at,
    valid: 1,
    message_id: messageId,
    role: 'assistant',
    finish_reason: 'stop',
    metrics: JSON.stringify({ input_tokens: inputTokens, context_input_tokens: inputTokens, output_tokens: outputTokens, cache_read_tokens: cacheReadTokens, cache_creation_tokens: cacheCreationTokens, tokens_per_sec: 100 }),
  });
  const metrics = analyzePassiveMessages([
    assistant(1, nowSec - 1200, 'old', 999999, 9999),
    assistant(2, nowSec - 300, 'a', 30000, 1000, 10000),
    assistant(3, nowSec - 300, 'a', 30000, 1000, 10000),
    assistant(4, nowSec - 120, 'b', 20000, 2000, 5000, 7000),
  ], nowSec);
  assert.equal(metrics.recent10m.turns, 2);
  assert.equal(metrics.recent10m.inputTokens, 50000);
  assert.equal(metrics.recent10m.outputTokens, 3000);
  assert.equal(metrics.recent10m.cacheReadTokens, 15000);
  assert.equal(metrics.recent10m.cacheCreationTokens, 7000);
  assert.equal(metrics.recent10m.totalTokens, 75000);
  assert.equal(Math.round(Number(metrics.recent10m.tokensPerMin)), 15000);
  assert.equal(metrics.recent10m.active, true);
});

test('local session snapshots invalidate when sqlite data changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-local-cache-'));
  const dbPath = join(dir, 'sessions.db');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, model TEXT, created_at INTEGER, last_activity_at INTEGER, hidden INTEGER)');
  db.exec('CREATE TABLE message_nodes (session_id TEXT, node_id INTEGER, created_at INTEGER, chat_message TEXT, metadata TEXT)');
  db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?)').run('s', 'Session', 'swe-2-high', 100, 100, 0);
  const insert = db.prepare('INSERT INTO message_nodes VALUES (?,?,?,?,?)');
  const message = (nodeId: number, at: number) => [
    's',
    nodeId,
    at,
    JSON.stringify({ message_id: `m${nodeId}`, role: 'assistant' }),
    JSON.stringify({ num_tokens_preceding: nodeId * 100 }),
  ] as const;
  insert.run(...message(1, 100));
  db.close();
  assert.equal(readLocalSessions(dbPath)[0]?.tokens, 100);
  assert.equal(readLocalSessions(dbPath)[0]?.working_directory, null);
  assert.equal(readLocalSessions(dbPath)[0]?.agent_mode, null);
  const mutable = readLocalSessions(dbPath);
  mutable[0].tokens = 999999;
  assert.equal(readLocalSessions(dbPath)[0]?.tokens, 100);
  const writer = new DatabaseSync(dbPath);
  writer.prepare('INSERT INTO message_nodes VALUES (?,?,?,?,?)').run(...message(2, 200));
  writer.prepare('UPDATE sessions SET last_activity_at = ? WHERE id = ?').run(200, 's');
  writer.close();
  assert.equal(readLocalSessions(dbPath)[0]?.tokens, 200);
});

test('passive sqlite projection preserves compaction metrics and skips malformed rows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-passive-projection-'));
  const dbPath = join(dir, 'sessions.db');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE message_nodes (session_id TEXT, node_id INTEGER, created_at INTEGER, chat_message TEXT, metadata TEXT)');
  const insert = db.prepare('INSERT INTO message_nodes VALUES (?,?,?,?,?)');
  const assistant = (nodeId: number, messageId: string, inputTokens: number, outputTokens: number, summarizedFrom: number | null = null, generationModel = 'swe-2-high') => [
    'visible',
    nodeId,
    nodeId,
    JSON.stringify({ message_id: messageId, role: 'assistant', content: 'x', metadata: { finish_reason: 'stop', generation_model: generationModel, metrics: { input_tokens: inputTokens, context_input_tokens: inputTokens, output_tokens: outputTokens, tokens_per_sec: 20 } } }),
    JSON.stringify({ summarized_from: summarizedFrom, num_tokens_preceding: inputTokens }),
  ] as const;
  insert.run(...assistant(12, 'pre', 180100, 30, null, 'swe-2-high-lightning'));
  insert.run(...assistant(13, 'summary', 5000, 100, 12));
  insert.run(...assistant(14, 'post', 60000, 20));
  insert.run('visible', 15, 15, '{not-json', '{}');
  insert.run('visible', 16, 16, null, '{}');
  insert.run('visible', 17, 17, 'null', JSON.stringify({ summarized_from: 12 }));
  insert.run('visible', 18, 18, JSON.stringify({ message_id: 'string-metrics', role: 'assistant', metadata: { metrics: JSON.stringify({ input_tokens: 999999, output_tokens: 999 }) } }), '{}');
  db.close();
  const metrics = readPassiveMetrics(dbPath).get('visible');
  assert.equal(metrics?.compactionRounds, 1);
  assert.equal(metrics?.preCompactionTokens, 180100);
  assert.equal(metrics?.postCompactionTokens, 60000);
  assert.equal(metrics?.assistantTurns, 2);
  assert.deepEqual(metrics?.modelUsage, [
    { model: 'swe-2-high-lightning', assistantTurns: 1, inputTokens: 180100, outputTokens: 30, cacheReadTokens: 0 },
    { model: 'swe-2-high', assistantTurns: 1, inputTokens: 60000, outputTokens: 20, cacheReadTokens: 0 },
  ]);
});

test('passive model usage separates the trailing 24h window', () => {
  const nowSec = 1_800_000_000;
  const row = (nodeId: number, createdAt: number, generationModel: string, inputTokens: number) => ({
    session_id: 's',
    node_id: nodeId,
    created_at: createdAt,
    valid: 1,
    message_id: `m-${nodeId}`,
    role: 'assistant',
    generation_model: generationModel,
    metrics: JSON.stringify({ input_tokens: inputTokens, output_tokens: 2, cache_read_tokens: 3 }),
  });
  const metrics = analyzePassiveMessages([
    row(1, nowSec - 100, 'new-model', 100),
    row(2, nowSec - 90000, 'old-model', 1000),
  ], nowSec);
  assert.deepEqual(metrics.modelUsage24h, [
    { model: 'new-model', assistantTurns: 1, inputTokens: 100, outputTokens: 2, cacheReadTokens: 3 },
  ]);
  assert.equal(metrics.modelUsage.length, 2);
});

test('recent burn metrics query only the visible recent window', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-burn-window-'));
  const dbPath = join(dir, 'sessions.db');
  const nowSec = Math.floor(Date.now() / 1000);
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE message_nodes (session_id TEXT, node_id INTEGER, created_at INTEGER, chat_message TEXT, metadata TEXT)');
  const insert = db.prepare('INSERT INTO message_nodes VALUES (?,?,?,?,?)');
  const assistant = (sessionId: string, nodeId: number, at: number, input: number) => [
    sessionId,
    nodeId,
    at,
    JSON.stringify({ message_id: `${sessionId}-${nodeId}`, role: 'assistant', content: 'x', metadata: { metrics: { input_tokens: input, output_tokens: 10, cache_read_tokens: 0, cache_creation_tokens: 0 } } }),
    '{}',
  ] as const;
  insert.run(...assistant('visible', 1, nowSec - 120, 5000));
  insert.run(...assistant('visible', 2, nowSec - 1200, 999999));
  insert.run(...assistant('other', 3, nowSec - 120, 999999));
  db.close();
  const metrics = readRecentBurnMetrics(dbPath, ['visible'], nowSec);
  assert.equal(metrics.get('visible')?.inputTokens, 5000);
  assert.equal(metrics.get('visible')?.turns, 1);
  assert.equal(metrics.has('other'), false);
});

test('risk notification keys are stable while measured values change', () => {
  assert.equal(riskNotificationKey({ kind: 'burn_velocity:hot', severity: 'warning' }), 'risk:warning:burn_velocity:hot');
  assert.notEqual(riskNotificationKey({ kind: 'burn_velocity:hot', severity: 'critical' }), riskNotificationKey({ kind: 'burn_velocity:hot', severity: 'warning' }));
});

test('burn pressure warns only for active high-velocity sessions', () => {
  const calm = assessBurnPressure({ turns: 1, inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, totalTokens: 1100, tokensPerMin: 1100, outputTokensPerMin: 100, active: true }, true);
  assert.equal(calm.level, 'none');
  const inactive = assessBurnPressure({ turns: 2, inputTokens: 200000, outputTokens: 5000, cacheReadTokens: 0, totalTokens: 205000, tokensPerMin: 20500, outputTokensPerMin: 500, active: false }, true);
  assert.equal(inactive.level, 'none');
  const hot = assessBurnPressure({ turns: 2, inputTokens: 90000, outputTokens: 5000, cacheReadTokens: 20000, totalTokens: 115000, tokensPerMin: 11500, outputTokensPerMin: 500, active: true }, true);
  assert.equal(hot.level, 'warning');
  const critical = assessBurnPressure({ turns: 2, inputTokens: 240000, outputTokens: 11000, cacheReadTokens: 0, totalTokens: 251000, tokensPerMin: 25100, outputTokensPerMin: 1100, active: true }, true);
  assert.equal(critical.level, 'critical');
  const switchedModel = assessBurnPressure({ turns: 1, inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, totalTokens: 110, tokensPerMin: 110, outputTokensPerMin: 10, active: true }, true);
  assert.equal(switchedModel.level, 'none');
});

test('usage aggregation tracks compaction context health', () => {
  const usage = (at: string, used: number) => ({ type: 'usage' as const, at, sessionId: 's', method: 'session/update', data: { used, size: 200000, _meta: {} } });
  const compaction = (at: string, status: string) => ({ type: 'notification' as const, at, sessionId: 's', method: '_cognition.ai/compaction', data: { status } });
  const stop = (at: string) => ({ type: 'agent_stopped' as const, at, sessionId: 's', method: '_cognition.ai/agent_stopped', data: { cause: 'complete', stats: { requestId: 'post-compact', inputTokens: 10, outputTokens: 5, tokensPerSec: 5, responseDimensions: [] } } });
  const summary = aggregateUsageEvents([
    usage('2026-12-01T00:00:00Z', 180000),
    compaction('2026-12-01T00:01:00Z', 'started'),
    compaction('2026-12-01T00:01:05Z', 'completed'),
    usage('2026-12-01T00:01:06Z', 60000),
    stop('2026-12-01T00:02:00Z'),
  ]);
  assert.equal(summary.context.compactionStarted, 1);
  assert.equal(summary.context.compactionCompleted, 1);
  assert.equal(summary.context.preCompactionTokens, 180000);
  assert.equal(summary.context.postCompactionTokens, 60000);
  assert.equal(summary.context.reclaimedTokens, 120000);
  assert.equal(Math.round(Number(summary.context.reclaimedPct)), 67);
  assert.equal(summary.context.postCompactionCompleteTurns, 1);
  assert.equal(Math.round(Number(summary.context.maxCtxPct)), 90);
});

test('hud payload stays syntactically valid JavaScript', () => {
  assert.doesNotThrow(() => new Function(HUD_PAYLOAD));
});


test('web console exposes phase 6 mobile interaction and analytics surfaces with syntactically valid inline scripts', () => {
  const ui = readFileSync(join(process.cwd(), 'src', 'ui', 'index.html'), 'utf8');
  const scripts = [...ui.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  assert.equal(scripts.length > 0, true);
  for (const script of scripts) assert.doesNotThrow(() => new Function(script));
  const scriptCheckDir = mkdtempSync(join(tmpdir(), 'devinpp-ui-script-check-'));
  scripts.forEach((script, index) => {
    const file = join(scriptCheckDir, `inline-${index}.js`);
    writeFileSync(file, script);
    const checked = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    assert.equal(checked.status, 0, `inline script ${index} failed node --check: ${checked.stderr}`);
  });
  assert.equal((ui.match(/function laneOf\(/g) || []).length, 1);
  assert.equal((ui.match(/function sidebarStatus\(/g) || []).length, 1);
  for (const expected of [
    'width=device-width, initial-scale=1, viewport-fit=cover',
    'apple-mobile-web-app-capable',
    'apple-mobile-web-app-status-bar-style',
    'manifest.webmanifest',
    'data-tab="search"',
    'id="create-modal"',
    '/api/analytics',
    '/api/search',
    '/api/session/transcript',
    '/api/interactions/respond',
    '/api/remote/pair',
    '@media (max-width: 760px)',
    'devinpp.remoteDeviceToken',
    'allow_once',
    '始终拒绝',
    'color-scheme: dark',
    'detail-banner-stack',
    'data-detail-view="transcript"',
    'id="ledger-list"',
    'async function load(fromPoll = false)',
    '#transcript-panel details[open]',
    "setInterval(() => { if (currentTab === \'sessions\') load(true); }, 3000)",
    'class="table-scroll"><table class="utable"',
    'pairingOfferHtml(r.activeOffer)',
    '没有匹配结果',
    'session-filter-strip',
    'setSessionRepoFilter',
    'toggleSessionUnreadOnly',
    'session-chip unread',
    'setSessionUnreadFlag',
    'renameSession',
    'renderSessionPlanPanel',
    'showSessionPlan',
    '桌面诊断',
    '运行凭证泄露扫描',
    '预演清理坏软链',
    '执行清理坏软链',
    'Plan Vault',
    'showPlanVaultFile',
  ]) assert.ok(ui.includes(expected), `missing ${expected}`);
});

test('hud payload executes cleanly with interactive waiting and working sessions', () => {
  function miniMatchOne(node: any, simple: string): boolean {
    simple = simple.trim();
    if (!simple) return false;
    if (simple.startsWith('#')) return (node._attrs?.id ?? node.id) === simple.slice(1);
    const attrEq = /^\[([a-zA-Z-]+)(?:([*^]?)="?([^"\]]+)"?)?\]$/.exec(simple);
    if (attrEq) {
      const val = node.getAttribute ? node.getAttribute(attrEq[1]) : null;
      if (attrEq[2] === undefined && attrEq[3] === undefined) return val !== null;
      if (attrEq[2] === '*') return typeof val === 'string' && val.includes(attrEq[3]);
      return val === attrEq[3];
    }
    if (simple.startsWith('.')) return String(node.className || '').split(/\s+/).includes(simple.slice(1));
    return String(node.tagName || '').toLowerCase() === simple.toLowerCase();
  }
  function miniQuery(root: any, selector: string, all: boolean): any[] {
    const out: any[] = [];
    for (const alt of selector.split(',')) {
      const parts = alt.trim().split(/\s+/).filter(Boolean);
      const walk = (node: any, depth: number) => {
        for (const child of (node.children || [])) {
          if (miniMatchOne(child, parts[0])) {
            if (parts.length === 1) {
              out.push(child);
              if (!all) return true;
            } else {
              const sub = miniQuery(child, parts.slice(1).join(' '), all);
              out.push(...sub);
              if (!all && out.length) return true;
            }
          }
          if (walk(child, depth + 1)) return true;
        }
        return false;
      };
      walk(root, 0);
      if (!all && out.length) break;
    }
    return out;
  }
  function fakeElement(tag = 'div'): any {
    const el: any = {
      tagName: tag.toUpperCase(),
      children: [] as any[],
      childNodes: [] as any[],
      style: {},
      dataset: {},
      className: '',
      textContent: '',
      innerHTML: '',
      parentElement: null,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      appendChild(child: any) { child.parentElement = el; el.children.push(child); el.childNodes.push(child); return child; },
      insertBefore(child: any) { child.parentElement = el; el.children.unshift(child); el.childNodes.unshift(child); return child; },
      remove() { if (el.parentElement) el.parentElement.children = el.parentElement.children.filter((x: any) => x !== el); el.parentElement = null; },
      _attrs: {} as Record<string, string>,
      setAttribute(name: string, value: string) { el._attrs[name] = String(value); },
      getAttribute(name: string) { return el._attrs[name] ?? null; },
      hasAttribute(name: string) { return name in el._attrs; },
      addEventListener() {}, removeEventListener() {},
      querySelector(sel: string) { return miniQuery(el, sel, false)[0] ?? null; },
      querySelectorAll(sel: string) { return miniQuery(el, sel, true); },
      closest: () => null, matches: () => false,
      compareDocumentPosition: () => 0, click() {}, focus() {},
      getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }),
      getClientRects: () => [],
    };
    Object.defineProperty(el, 'lastElementChild', { get: () => el.children[el.children.length - 1] ?? null });
    return el;
  }
  const body = fakeElement('body');
  const documentMock = {
    body,
    documentElement: fakeElement('html'),
    createElement: (tag: string) => fakeElement(tag),
    createElementNS: (_ns: string, tag: string) => fakeElement(tag),
    getElementById: (id: string) => {
      const walk = (node: any): any => {
        if ((node._attrs?.id ?? node.id) === id) return node;
        for (const child of (node.children || [])) {
          const found = walk(child);
          if (found) return found;
        }
        return null;
      };
      return walk(body);
    },
    querySelector: (sel: string) => miniQuery(body, sel, false)[0] ?? null,
    querySelectorAll: (sel: string) => miniQuery(body, sel, true),
    addEventListener() {},
    execCommand: () => true,
  };
  const windowMock: any = { innerWidth: 1280, open() {}, addEventListener() {}, removeEventListener() {} };
  const state = {
    port: 3426,
    features: {},
    sessions: [],
    queue: [],
    dispatching: [],
    pendingInteractions: [{ id: 'inter_0123456789abcdef01234567', sessionId: 'sq', kind: 'question', title: 'Pick', createdAt: '', expiresAt: '' }],
    ped: {
      shieldMode: 'protect',
      shieldBlocks: 2,
      activeGateCount: 1,
      doomLoopSessions: 1,
      fleetRunning: 2,
      cacheWarmthSec: 145,
      cacheWarmthSessionId: 'sw',
    },
    runtimeHealth: { devinApp: { status: 'ram_warning', ramWarning: true, rssMb: 2800 } },
    diagnosticsSummary: {
      totalRssBytes: 3 * 1024 * 1024 * 1024,
      acpRssBytes: 512 * 1024 * 1024,
      rendererRssBytes: 1024 * 1024 * 1024,
      processCount: 9,
      alertCount: 1,
      topAlert: { severity: 'critical', title: 'ACP memory critical', detail: 'acp process exceeded watchdog budget' },
    },
    locals: [
      { id: 'sq', title: 'question', repoName: 'devinpp', gitBranch: 'main', working_directory: '/tmp/devinpp', unread: true, assessment: { status: 'waiting_question', label: '等你回答' }, liveHook: null },
      { id: 'sp', title: 'permission', assessment: { status: 'waiting_permission', label: '等你授权' }, liveHook: null },
      { id: 'sw', title: 'working', repoName: 'devinpp', gitBranch: 'feat/desktop-companion-v2', working_directory: '/tmp/devinpp', assessment: { status: 'working', label: '运行中 · exec' }, liveHook: { toolName: 'exec', state: 'working', doomLoop: { active: true, kind: 'repeat', detail: 'same command' } }, tokens: 130000, contextWindow: 262000 },
    ],
  };
  const localStorageMock = { getItem: () => null, setItem() {} };
  const nodeConstants = { DOCUMENT_POSITION_PRECEDING: 2 };
  const result = new Function('document', 'window', 'localStorage', 'Node', `return (${buildExpression(state)})`)(documentMock, windowMock, localStorageMock, nodeConstants);
  assert.equal(result, 'devinpp-hud-ok');
  assert.ok(windowMock.__devinppRuntime, 'versioned runtime installed');
  assert.equal(windowMock.__devinppRuntime.version, HUD_RUNTIME_VERSION);
  const dock = documentMock.getElementById('devinpp-dock');
  assert.ok(dock, 'native dock mounts');
  // open the status popover through the runtime api, then verify its content
  windowMock.__devinppRuntime.openPopover('status');
  const deepText = (node: any): string => [node.textContent || '', ...(node.children || []).map((child: any) => deepText(child))].join(' ');
  const hudText = deepText(body);
  assert.ok(hudText.includes('devinpp@feat/desktop-companion-v2'), 'repo/branch pill renders in the runtime HUD');
  assert.ok(hudText.includes('⚠ RAM'), 'RAM watchdog alert chip renders in the runtime HUD');
  assert.ok(hudText.includes('排队下轮'), 'mid-turn queue control renders in the runtime HUD');
  assert.equal(HUD_PAYLOAD.includes('innerHTML'), false);
  for (const expected of [
    'Queue Next Prompt for Active Session (#62)',
    'Open Desktop Diagnostics (#25 / #34)',
    '/api/chain/add',
    '?tab=boost&sub=diagnostics',
  ]) assert.ok(HUD_PAYLOAD.includes(expected), `missing HUD payload feature ${expected}`);
});

test('dock geometry never overlaps macos titlebar', () => {
  // the top 0-40px of devin desktop is traffic lights + tabs; the dock must sit below 42px
  const topMatch = /#devinpp-dock\{position:fixed;top:(\d+)px/.exec(HUD_PAYLOAD);
  assert.ok(topMatch, 'dock uses fixed positioning with explicit top');
  assert.ok(Number(topMatch![1]) >= 42, `dock top ${topMatch![1]}px must be >= 42px`);
  assert.equal(HUD_PAYLOAD.includes('innerHTML'), false, 'zero innerHTML anywhere in payload');
});

test('click-outside dismissal closes the popover but inside clicks keep it open', () => {
  const listeners: Array<{ type: string; fn: any }> = [];
  const mkEl = (tag = 'div'): any => {
    const el: any = {
      tagName: tag.toUpperCase(), children: [], style: {}, dataset: {}, className: '', textContent: '',
      _attrs: {} as Record<string, string>,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      appendChild(c: any) { el.children.push(c); return c; },
      insertBefore(c: any) { el.children.unshift(c); return c; },
      remove() {}, setAttribute(n: string, v: string) { el._attrs[n] = String(v); },
      getAttribute(n: string) { return el._attrs[n] ?? null; },
      addEventListener() {}, focus() {}, click() {},
      querySelector: (sel: string) => {
        const walk = (node: any): any => {
          for (const child of node.children || []) {
            const role = child._attrs?.['data-role'];
            if (sel === '[data-role="list"]' && role === 'list') return child;
            if (sel === '[data-role="status"]' && role === 'status') return child;
            if (sel === '[data-role="dot"]' && role === 'dot') return child;
            if (sel === '[data-role="quota"]' && role === 'quota') return child;
            if (sel === '[data-role="badge"]' && role === 'badge') return child;
            if (sel === '[data-role="cache"]' && role === 'cache') return child;
            const found = walk(child);
            if (found) return found;
          }
          return null;
        };
        return walk(el);
      },
      querySelectorAll: () => [],
      contains: (n: any) => {
        const walk = (node: any): boolean => (node.children || []).some((c: any) => c === n || walk(c));
        return walk(el);
      },
    };
    Object.defineProperty(el, 'id', {
      get: () => el._attrs.id ?? el._id ?? '',
      set: (v: string) => { el._id = v; el._attrs.id = v; },
    });
    return el;
  };
  const body = mkEl('body');
  const documentMock: any = {
    body,
    documentElement: mkEl('html'),
    createElement: (t: string) => mkEl(t),
    createElementNS: (_ns: string, t: string) => mkEl(t),
    getElementById(id: string) {
      const walk = (node: any): any => {
        if ((node._attrs?.id ?? '') === id) return node;
        for (const child of node.children || []) {
          const f = walk(child);
          if (f) return f;
        }
        return null;
      };
      return walk(body);
    },
    querySelector(sel: string) {
      if (sel === '#devinpp-cmd-palette') return this.getElementById('devinpp-cmd-palette');
      if (sel === '#devinpp-dock') return this.getElementById('devinpp-dock');
      return null;
    },
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const windowMock: any = {
    innerWidth: 1280, open() {},
    addEventListener(type: string, fn: any) { listeners.push({ type, fn }); },
    removeEventListener() {},
  };
  const state = { port: 3426, features: {}, locals: [], sessions: [], queue: [], dispatching: [] };
  const result = new Function('document', 'window', 'localStorage', 'Node', `return (${buildExpression(state)})`)(documentMock, windowMock, { getItem: () => null, setItem() {} }, {});
  assert.equal(result, 'devinpp-hud-ok');
  windowMock.__devinppRuntime.openPopover('status');
  const palette = documentMock.getElementById('devinpp-cmd-palette');
  assert.ok(palette, 'palette exists');
  assert.equal(palette.style.display, 'flex', 'popover open');
  const pointerdowns = listeners.filter((l) => l.type === 'pointerdown');
  assert.ok(pointerdowns.length >= 1, 'pointerdown capture listener installed');
  // inside click: composedPath contains the palette -> stays open
  const insideEv = { target: palette, composedPath: () => [palette, body] };
  pointerdowns[0].fn(insideEv);
  assert.equal(palette.style.display, 'flex', 'inside click keeps popover open');
  // outside click: path has neither palette nor dock -> closes
  const outside = mkEl('div');
  const outsideEv = { target: outside, composedPath: () => [outside, body] };
  pointerdowns[0].fn(outsideEv);
  assert.equal(palette.style.display, 'none', 'outside click closes popover');
  // reopen then mousedown outside also closes
  windowMock.__devinppRuntime.openPopover('status');
  assert.equal(palette.style.display, 'flex');
  const mousedowns = listeners.filter((l) => l.type === 'mousedown');
  assert.ok(mousedowns.length >= 1, 'mousedown capture listener installed');
  mousedowns[0].fn({ target: outside, composedPath: () => [outside, body] });
  assert.equal(palette.style.display, 'none', 'mousedown outside closes popover');
});

test('runtime delta protocol installs once and applies state deltas', () => {
  const windowMock: any = { __devinppRuntime: null };
  const delta = buildDeltaExpression({ port: 3426 });
  // before install: expression evaluates to the need-install sentinel
  const preInstall = new Function('window', `return (${delta})`)(windowMock);
  assert.equal(preInstall, 'devinpp-need-install');
  // after install: delta calls applyState and returns its result
  let applied: any = null;
  windowMock.__devinppRuntime = {
    version: HUD_RUNTIME_VERSION,
    applyState(s: any) { applied = s; return 'devinpp-hud-ok'; },
  };
  const postInstall = new Function('window', `return (${delta})`)(windowMock);
  assert.equal(postInstall, 'devinpp-hud-ok');
  assert.deepEqual(applied, { port: 3426 });
  // version mismatch triggers reinstall sentinel
  windowMock.__devinppRuntime.version = 'stale-version';
  assert.equal(new Function('window', `return (${delta})`)(windowMock), 'devinpp-need-install');
  // compact projection strips heavy fields
  const compact = compactHudState({
    port: 3426,
    locals: [{ id: 'x', title: 't', transcript: 'x'.repeat(50000), hugeField: 'y'.repeat(10000), assessment: { status: 'working', label: 'l', extra: 'z'.repeat(5000) } }],
    sessions: [], queue: [], dispatching: [],
  }) as any;
  assert.ok(JSON.stringify(compact).length < 3000, 'compact projection stays small');
  assert.equal(compact.locals[0].transcript, undefined);
  assert.equal(compact.locals[0].hugeField, undefined);
  assert.equal(compact.locals[0].assessment.status, 'working');
});

// minimal DOM/window stand-ins for payload-install tests: enough for the
// bootstrap to reach devinpp-hud-ok while we count listeners, timers, fetches.
function hudInstallHarness() {
  const listeners: Array<{ type: string; fn: any; cap: any }> = [];
  const removed: Array<{ type: string; fn: any }> = [];
  const intervals = new Map<number, { cb: () => void; ms: number }>();
  const clearedIds: number[] = [];
  let nextTimerId = 0;
  const mkEl = (): any => {
    const el: any = {
      children: [], style: {}, dataset: {}, className: '', textContent: '', parentElement: null,
      _attrs: {} as Record<string, string>,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      appendChild(c: any) { c.parentElement = el; el.children.push(c); return c; },
      insertBefore(c: any) { c.parentElement = el; el.children.unshift(c); return c; },
      remove() { if (el.parentElement) el.parentElement.children = el.parentElement.children.filter((x: any) => x !== el); el.parentElement = null; },
      setAttribute(n: string, v: string) { el._attrs[n] = String(v); },
      getAttribute(n: string) { return el._attrs[n] ?? null; },
      addEventListener() {}, removeEventListener() {},
      querySelector: () => null, querySelectorAll: () => [],
      getClientRects: () => [], focus() {},
    };
    Object.defineProperty(el, 'id', { get: () => el._attrs.id ?? '', set: (v: string) => { el._attrs.id = v; } });
    Object.defineProperty(el, 'firstChild', { get: () => el.children[0] ?? null });
    return el;
  };
  const body = mkEl();
  const fakeDocument: any = {
    hidden: false,
    body,
    head: mkEl(),
    documentElement: mkEl(),
    title: '',
    createElement: () => mkEl(),
    createElementNS: () => mkEl(),
    getElementById(id: string) {
      const walk = (n: any): any => {
        if (n._attrs?.id === id) return n;
        for (const c of n.children || []) { const f = walk(c); if (f) return f; }
        return null;
      };
      return walk(body);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const win: any = {
    addEventListener: (type: string, fn: any, cap: any) => listeners.push({ type, fn, cap }),
    removeEventListener: (type: string, fn: any) => {
      removed.push({ type, fn });
      const i = listeners.findIndex((l) => l.fn === fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    setInterval: (cb: () => void, ms: number) => { const id = ++nextTimerId; intervals.set(id, { cb, ms }); return id; },
    clearInterval: (id: number) => { clearedIds.push(id); intervals.delete(id); },
    setTimeout: () => 0,
  };
  let fetches = 0;
  const fetchStub = () => { fetches++; return Promise.reject(new Error('offline')); };
  const localStorageMock = { getItem: () => null, setItem() {} };
  const state = { port: 3426, features: {}, locals: [], sessions: [], queue: [], dispatching: [] };
  const run = () => new Function('document', 'window', 'localStorage', 'fetch', 'setTimeout', `return (${buildExpression(state)})`)(fakeDocument, win, localStorageMock, fetchStub, () => 0);
  return { listeners, removed, intervals, clearedIds, fakeDocument, win, state, run, fetchesCount: () => fetches };
}

test('hud payload generation token rebinds timers and listeners on reinstall', () => {
  // reinjection brings a whole new set of closures; a lost runtime (context
  // reset, devtools clearing window state) forces a second installRuntime on
  // the same version — the generation counter must move and gen-1's persistent
  // hooks must be retired, never stacked.
  const h = hudInstallHarness();
  assert.equal(h.run(), 'devinpp-hud-ok');
  assert.equal(h.win.__devinppGeneration, 1);
  const gen1Poller = h.win.__devinppTasksPoller;
  const gen1Watchdog = h.win.__devinppOfflineWatchdog;
  assert.ok(gen1Poller && gen1Watchdog, 'poller + watchdog armed');
  assert.equal([...h.intervals.values()].filter((t) => t.ms === 45000).length, 1);
  assert.equal([...h.intervals.values()].filter((t) => t.ms === 5000).length, 1);
  const gen1Listeners = h.listeners.slice();
  assert.equal(gen1Listeners.length, 4, 'keydown x2 + pointerdown + mousedown');
  const gen1PollerCb = h.intervals.get(gen1Poller)!.cb;

  h.win.__devinppRuntime = null; // lost runtime: forces installRuntime on next eval
  assert.equal(h.run(), 'devinpp-hud-ok');
  assert.equal(h.win.__devinppGeneration, 2);
  assert.notEqual(h.win.__devinppTasksPoller, gen1Poller);
  assert.notEqual(h.win.__devinppOfflineWatchdog, gen1Watchdog);
  assert.ok(h.clearedIds.includes(gen1Poller), 'gen-1 tasks poller cleared on reinstall');
  assert.ok(h.clearedIds.includes(gen1Watchdog), 'gen-1 watchdog cleared on reinstall');
  assert.equal([...h.intervals.values()].filter((t) => t.ms === 45000).length, 1, 'exactly one tasks poller after reinstall');
  assert.equal([...h.intervals.values()].filter((t) => t.ms === 5000).length, 1, 'exactly one watchdog after reinstall');
  for (const l of gen1Listeners) assert.ok(h.removed.some((r) => r.fn === l.fn), 'gen-1 listener removed');
  assert.equal(h.listeners.length, 4, 'only live-generation listeners remain attached');

  // a stale-generation tick must self-terminate silently without doing work
  const at = h.fetchesCount();
  gen1PollerCb();
  assert.equal(h.fetchesCount(), at, 'stale poller does not fetch');
});

test('hud payload skips network work while the page is hidden', () => {
  const h = hudInstallHarness();
  h.fakeDocument.hidden = true; // page already hidden when the payload installs
  assert.equal(h.run(), 'devinpp-hud-ok');
  const pollerCb = [...h.intervals.values()].find((t) => t.ms === 45000)!.cb;
  const watchdogCb = [...h.intervals.values()].find((t) => t.ms === 5000)!.cb;

  const at = h.fetchesCount();
  pollerCb();
  assert.equal(h.fetchesCount(), at, 'tasks poller does not fetch while hidden');
  watchdogCb();
  assert.equal(h.fetchesCount(), at, 'watchdog minimal tick stays DOM-only while hidden');
  assert.equal(h.win.__devinppRuntime.applyState(h.state), 'devinpp-hud-ok');
  assert.equal(h.fetchesCount(), at, 'applyState data plane does no network work while hidden');

  h.fakeDocument.hidden = false;
  pollerCb();
  assert.equal(h.fetchesCount(), at + 1, 'tasks poller fetches once when visible again');
  h.win.__devinppRuntime.applyState(h.state);
  assert.ok(h.fetchesCount() > at + 1, 'applyState data plane resumes fetches when visible');
});

test('slate composer insertion uses paste transactions and never wipes contenteditable', () => {
  // behavioral proof: inserting into a slate-style composer dispatches a paste
  // ClipboardEvent carrying the text, never wipes textContent directly.
  const pasteEvents: any[] = [];
  const composer: any = {
    tagName: 'DIV', children: [], style: {}, className: '', textContent: 'existing slate text',
    _attrs: { 'data-devin-input-box': 'true', contenteditable: 'true' } as Record<string, string>,
    parentNode: null,
    setAttribute(n: string, v: string) { composer._attrs[n] = String(v); },
    getAttribute(n: string) { return composer._attrs[n] ?? null; },
    hasAttribute(n: string) { return n in composer._attrs; },
    addEventListener() {},
    appendChild(c: any) { composer.children.push(c); return c; },
    focus() {},
    contains: () => false,
    closest: () => null,
    getBoundingClientRect: () => ({ left: 10, right: 500, top: 600, bottom: 640, width: 490, height: 40 }),
    dispatchEvent(ev: any) { pasteEvents.push(ev); return true; },
    querySelector: () => null, querySelectorAll: () => [],
  };
  const container: any = {
    tagName: 'DIV', children: [composer], style: {}, className: '', textContent: '',
    _attrs: { 'data-input-container': 'true' } as Record<string, string>,
    setAttribute() {}, getAttribute(n: string) { return container._attrs[n] ?? null; }, hasAttribute(n: string) { return n in container._attrs; },
    addEventListener() {}, appendChild(c: any) { container.children.push(c); return c; }, focus() {},
    contains: () => false, closest: () => null,
    getBoundingClientRect: () => ({ left: 0, right: 500, top: 590, bottom: 650, width: 500, height: 60 }),
    dispatchEvent: () => true, querySelector: () => null, querySelectorAll: () => [],
  };
  composer.parentNode = container;
  const body: any = {
    tagName: 'BODY', children: [container], style: {}, className: '', textContent: '',
    _attrs: {} as Record<string, string>,
    setAttribute() {}, getAttribute: () => null, hasAttribute: () => false,
    addEventListener() {}, appendChild(c: any) { body.children.push(c); return c; }, focus() {},
    insertBefore(c: any) { body.children.unshift(c); return c; },
    contains: () => false, closest: () => null,
    getBoundingClientRect: () => ({ left: 0, right: 1280, top: 0, bottom: 800, width: 1280, height: 800 }),
    dispatchEvent: () => true, querySelector: () => null, querySelectorAll: () => [],
  };
  const deepWalk = (node: any, pred: (n: any) => boolean, out: any[]) => {
    for (const child of node.children || []) {
      if (pred(child)) out.push(child);
      deepWalk(child, pred, out);
    }
    return out;
  };
  const documentMock: any = {
    body,
    documentElement: { setAttribute() {}, appendChild(c: any) { return c; }, style: {} },
    createElement: (t: string) => ({ tagName: t.toUpperCase(), children: [], style: {}, className: '', textContent: '', _attrs: {}, setAttribute() {}, getAttribute: () => null, hasAttribute: () => false, appendChild(c: any) { (this as any).children.push(c); return c; }, classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, focus() {} }),
    createElementNS: (_ns: string, t: string) => documentMock.createElement(t),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: (sel: string) => {
      if (sel.includes('data-devin-input-box')) {
        return deepWalk(body, (n) => n.getAttribute && n.getAttribute('data-devin-input-box') === 'true' && n.getAttribute('contenteditable') === 'true', []);
      }
      return [];
    },
    addEventListener() {},
    execCommand: () => false,
    createRange: () => ({ selectNodeContents() {}, collapse() {}, setStart() {} }),
    createTreeWalker: () => ({ nextNode: () => null, currentNode: null }),
  };
  const windowMock: any = { innerWidth: 1280, innerHeight: 800, open() {}, addEventListener() {}, removeEventListener() {}, getSelection: () => null };
  // shim the paste primitives node lacks
  const prevDT = (globalThis as any).DataTransfer;
  const prevCE = (globalThis as any).ClipboardEvent;
  (globalThis as any).DataTransfer = class { data = new Map<string, string>(); setData(t: string, v: string) { this.data.set(t, v); } getData(t: string) { return this.data.get(t) ?? ''; } };
  (globalThis as any).ClipboardEvent = class { type: string; clipboardData: any; defaultPrevented = false; constructor(type: string, init: any) { this.type = type; this.clipboardData = init?.clipboardData; } };
  try {
    const state = { port: 3426, features: {}, locals: [], sessions: [], queue: [], dispatching: [] };
    const result = new Function('document', 'window', 'localStorage', 'Node', `return (${buildExpression(state)})`)(documentMock, windowMock, { getItem: () => null, setItem() {} }, {});
    assert.equal(result, 'devinpp-hud-ok');
    const rt = windowMock.__devinppRuntime;
    assert.ok(rt, 'runtime installed');
    const before = composer.textContent;
    rt.insertIntoComposer('INSERTED_PROMPT_TEXT');
    assert.ok(pasteEvents.length >= 1, 'paste ClipboardEvent dispatched to composer');
    assert.equal(pasteEvents[0].type, 'paste');
    assert.equal(pasteEvents[0].clipboardData.getData('text/plain'), 'INSERTED_PROMPT_TEXT');
    assert.equal(composer.textContent, before, 'composer textContent never wiped by direct assignment');
    // and inputs inside devinpp UI are ignored: a contenteditable inside the palette must never win
    assert.equal(typeof rt.findDevinComposer, 'function');
  } finally {
    if (prevDT === undefined) delete (globalThis as any).DataTransfer; else (globalThis as any).DataTransfer = prevDT;
    if (prevCE === undefined) delete (globalThis as any).ClipboardEvent; else (globalThis as any).ClipboardEvent = prevCE;
  }
  // static contracts
  assert.match(HUD_PAYLOAD, /data-devin-input-box/);
  assert.match(HUD_PAYLOAD, /data-input-container/);
  assert.match(HUD_PAYLOAD, /new ClipboardEvent\('paste'/);
  assert.match(HUD_PAYLOAD, /DataTransfer/);
  assert.match(HUD_PAYLOAD, /selectNodeContents/);
  assert.match(HUD_PAYLOAD, /data-slate-string/);
  assert.ok(!HUD_PAYLOAD.includes('composer.textContent ='), 'never assigns textContent on the composer');
  assert.ok(!HUD_PAYLOAD.includes('el.textContent = text'), 'never wholesale-assigns contenteditable text');
  // behaviorally: findDevinComposer/insertIntoComposer are exposed on the runtime api
  assert.match(HUD_PAYLOAD, /insertIntoComposer,/);
  assert.match(HUD_PAYLOAD, /findDevinComposer,/);
  // and inputs inside devinpp's own UI are strictly excluded from composer search
  assert.match(HUD_PAYLOAD, /insideDevinppUi/);
  assert.match(HUD_PAYLOAD, /devinpp-cmd-palette/);
});

test('cooldown detector uses exact UTC reset evidence when official error includes one', () => {
  const alerts = detectCooldown([{ type: 'notification', at: '2026-12-02T20:56:26.444Z', data: { message: 'Reached free model rate limit. Your limit will reset in 3 minutes (at 21:01 UTC).' } }]);
  assert.equal(alerts[0].evidence.resetSeconds, 274);
});

test('official rate-limit reset prefers exact UTC time over inaccurate relative text', () => {
  const now = Date.parse('2026-12-02T20:56:26.444Z');
  const text = '-32010: Reached free model rate limit. Please switch to a different model. Your limit will reset in 3 minutes (at 21:01 UTC).';
  assert.equal(parseResetAtFromText(text, now), '2026-12-02T21:01:00.000Z');
});

test('core reset parser covers the same notification formats as Desktop ingestion', () => {
  const now = Date.parse('2026-12-02T20:00:00.000Z');
  assert.equal(Date.parse(parseResetAtFromText('Reached free model rate limit. Try again in 5 minutes.', now)!) - now, 5 * 60_000);
  assert.equal(Date.parse(parseResetAtFromText('免费模型限流，3分钟后重置', now)!) - now, 3 * 60_000);
  assert.ok(Date.parse(parseResetAtFromText('Rate limit resets at 4:35 PM', now)!) > now);
  assert.equal(parseResetAtFromText('Reached free model rate limit. Retry at 9:01 PM UTC.', now), '2026-12-02T21:01:00.000Z');
  assert.equal(parseResetAtFromText('Reached free model rate limit. Retry until 9:01 PM UTC.', now), '2026-12-02T21:01:00.000Z');
  assert.equal(Date.parse(parseResetAtFromText('model_cooldown free model rate limit {"reset_seconds":90}', now)!) - now, 90_000);
  assert.equal(Date.parse(parseResetAtFromText('model_cooldown free model rate limit {\"reset_seconds\":45}', now)!) - now, 45_000);
});

test('core and Desktop reset parsers agree on generated supported notifications', () => {
  const parseDesktop = new Function(RATE_LIMIT_NOTIFICATION_PARSER + '; return parseRateLimitNotificationText;')();
  const now = Date.parse('2026-12-02T20:00:00.000Z');
  for (let seed = 1; seed <= 40; seed += 1) {
    const amount = 1 + (seed % 180);
    const cases = [
      `Reached free model rate limit. Try again in ${amount} minutes.`,
      `Reached free model rate limit. Retry after ${amount} seconds.`,
      `免费模型限流，${amount}分钟后重置`,
      `免费模型限流，还有${amount}秒`,
      `Reached free model rate limit. Your limit will reset in ${amount} minutes (at 9:01 PM UTC).`,
      `Reached free model rate limit. Your limit will reset in ${amount} minutes (until 9:01 PM UTC).`,
      `model_cooldown free model rate limit {"reset_seconds":${amount}}`,
    ];
    for (const text of cases) {
      const core = parseResetAtFromText(text, now);
      const desktop = parseDesktop(text, now)?.resetAt ?? undefined;
      assert.equal(core, desktop, `${seed}: ${text}`);
    }
  }
});

test('ledger append reads preserve the event prefix across generated chunk boundaries', () => {
  const random = (seed: number) => {
    let state = seed >>> 0;
    return () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 0x100000000;
    };
  };
  for (let seed = 1; seed <= 80; seed += 1) {
    const rand = random(seed);
    const dir = mkdtempSync(join(tmpdir(), 'devinpp-ledger-property-'));
    const path = join(dir, 'events.jsonl');
    writeFileSync(path, '');
    const expected: any[] = [];
    let previous: any[] = [];
    for (let eventIndex = 0; eventIndex < 5; eventIndex += 1) {
      const event = { type: 'notification', at: `2026-01-01T00:00:0${eventIndex}.000Z`, method: `m${seed}-${eventIndex}`, data: { text: `事件${seed}-${eventIndex} unicode` } };
      const bytes = Buffer.from(JSON.stringify(event) + '\n', 'utf8');
      let offset = 0;
      while (offset < bytes.length) {
        const remaining = bytes.length - offset;
        const length = remaining === 1 ? 1 : Math.max(1, Math.floor(rand() * Math.min(remaining, 17)));
        appendFileSync(path, bytes.subarray(offset, offset + length));
        offset += length;
        const current = readEvents(path);
        assert.ok(current.length >= previous.length, `seed ${seed} event ${eventIndex}: event count regressed`);
        for (let i = 0; i < previous.length; i += 1) assert.deepEqual(current[i], previous[i], `seed ${seed} event ${eventIndex}: prefix changed at ${i}`);
        previous = current;
      }
      expected.push(event);
      assert.deepEqual(readEvents(path), expected, `seed ${seed} lost ordering after complete event ${eventIndex}`);
    }
  }
});

test('ledger reads reuse complete lines and append incrementally without losing unicode or final lines', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-ledger-cache-'));
  const path = join(dir, 'events.jsonl');
  const first = { type: 'notification', at: '2026-01-01T00:00:00.000Z', method: 'one', data: { text: '第一行' } };
  writeFileSync(path, JSON.stringify(first) + '\n');
  assert.equal(readEvents(path).length, 1);
  assert.equal(readEvents(path)[0]?.data.text, '第一行');
  const second = { type: 'notification', at: '2026-01-01T00:00:01.000Z', method: 'two', data: { text: '第二行 unicode' } };
  const bytes = Buffer.from(JSON.stringify(second) + '\n', 'utf8');
  const split = bytes.findIndex((byte) => byte > 127);
  appendFileSync(path, bytes.subarray(0, split));
  assert.equal(readEvents(path).length, 1);
  appendFileSync(path, bytes.subarray(split));
  const events = readEvents(path);
  assert.equal(events.length, 2);
  assert.equal(events[1]?.data.text, '第二行 unicode');
  writeFileSync(path, JSON.stringify(first));
  const rewritten = readEvents(path);
  assert.equal(rewritten.length, 1);
  assert.equal(rewritten[0]?.method, 'one');
});

test('web console and Desktop HUD scripts remain parseable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-ui-syntax-'));
  const html = readFileSync(join(process.cwd(), 'src', 'ui', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  assert.equal(scripts.length > 0, true);
  assert.match(html, /24h 模型归因/);
  assert.match(html, /modelUsage24hRows \? renderModelUsageTable/);
  assert.match(html, /24h in\+cache/);
  assert.match(html, /usage24hCell/);
  const sources = [['hud.js', HUD_PAYLOAD], ...scripts.map((source, index) => [`web-${index}.js`, source] as const)];
  for (const [name, source] of sources) {
    const file = join(dir, name);
    writeFileSync(file, source);
    const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    assert.equal(res.status, 0, `${name}: ${res.stderr}`);
  }
});

test('desktop rate-limit notification parser extracts relative and exact reset times', () => {
  const parse = new Function(RATE_LIMIT_NOTIFICATION_PARSER + '; return parseRateLimitNotificationText;')();
  const now = Date.parse('2026-12-02T20:00:00.000Z');
  const relative = parse('Rate limit reached. Try again in 5 minutes.', now);
  assert.equal(Date.parse(relative.resetAt) - now, 5 * 60_000);
  const chinese = parse('免费模型限流，3分钟后重置', now);
  assert.equal(Date.parse(chinese.resetAt) - now, 3 * 60_000);
  const exact = parse('Rate limit resets at 4:35 PM', now);
  assert.ok(Date.parse(exact.resetAt) > now);
  const official = parse('Reached free model rate limit. Your limit will reset in 3 minutes (at 21:01 UTC).', Date.parse('2026-12-02T20:56:26.444Z'));
  assert.equal(official.resetAt, '2026-12-02T21:01:00.000Z');
  assert.equal(parse('Software update available', now), null);
});

test('service port ownership helpers recognize orphaned devinpp daemons', () => {
  assert.deepEqual(parseLsofPortOwners('p28433\ncnode\nf16\nn127.0.0.1:3426\n'), [{ pid: 28433, command: 'node', name: '127.0.0.1:3426' }]);
  assert.deepEqual(parseLsofPortOwners('p1\ncnode\nn[::1]:3426\n'), []);
  assert.deepEqual(parseLsofPortOwners('p2\ncnode\nn*:3426\n'), [{ pid: 2, command: 'node', name: '*:3426' }]);
  assert.equal(parseLaunchctlPid('state = running\n\tpid = 38894\n'), 38894);
});

test('service restart helper kills an orphaned devinpp daemon port owner', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-service-owner-'));
  mkdirSync(join(dir, 'src'), { recursive: true });
  const script = join(dir, 'src', 'cli.ts');
  const port = Number(testPort());
  writeFileSync(script, `require('node:http').createServer((req, res) => { if (req.url === '/api/identity') { res.end(JSON.stringify({ repoRoot: process.env.DEVINPP_TEST_REPO_ROOT })); } else { res.statusCode = 404; res.end(); } }).listen(${port}, '127.0.0.1');\n`);
  const child = spawn(process.execPath, [script, 'serve'], { env: { ...process.env, DEVINPP_TEST_REPO_ROOT: process.cwd() }, stdio: 'ignore' });
  try {
    const deadline = Date.now() + 5000;
    let killed: number[] = [];
    while (Date.now() < deadline) {
      try {
        killed = stopUnmanagedDaemonPortOwners(port);
        if (killed.length) break;
      } catch {
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.deepEqual(killed, [child.pid]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(child.exitCode !== null || child.signalCode !== null, true);
  } finally {
    if (child.exitCode == null && child.signalCode == null) child.kill();
  }
});

test('service port reconciliation rejects wrong endpoints and ignores ipv6-only listeners', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-service-foreign-'));
  mkdirSync(join(dir, 'src'), { recursive: true });
  const script = join(dir, 'src', 'cli.ts');
  const port = Number(testPort());
  writeFileSync(script, `require('node:http').createServer((req, res) => res.end(JSON.stringify({ repoRoot: '/not/devinpp' }))).listen(${port}, '127.0.0.1');\n`);
  const child = spawn(process.execPath, [script, 'serve'], { stdio: 'ignore' });
  try {
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.throws(() => stopUnmanagedDaemonPortOwners(port), /not the devinpp daemon/);
    assert.equal(child.exitCode, null);
  } finally {
    if (child.exitCode == null && child.signalCode == null) child.kill();
  }

  const ipv6Port = Number(testPort());
  const ipv6 = createServer();
  try {
    await new Promise((resolve, reject) => {
      ipv6.once('error', reject);
      ipv6.listen(ipv6Port, '::1', () => resolve(null));
    });
    assert.deepEqual(stopUnmanagedDaemonPortOwners(ipv6Port), []);
  } finally {
    ipv6.close();
  }
});

test('official cloud snapshot discovers the single org and normalizes quota/automation evidence', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-official-cloud-'));
  const credentials = join(dir, 'credentials.toml');
  writeFileSync(credentials, 'windsurf_api_key = "fixture-key"\n');
  const calls: string[] = [];
  const fetchImpl = async (input: string) => {
    calls.push(input);
    const json = async () => {
      if (input.endsWith('/api/organizations')) return [{ org_id: 'org-one', display_name: 'Org' }];
      if (input.endsWith('/api/org-one/billing/quota/usage')) return { weekly_percentage: 97, daily_percentage: 0, weekly_reset_at: '2026-12-06T00:00:00-08:00' };
      if (input.endsWith('/api/org-one/automations')) return [{ automation_id: 'a1', name: 'nightly', enabled: true, triggers: [{ event_type: 'schedule' }], max_acu_limit: null, can_turn_off: true }];
      throw new Error(`unexpected ${input}`);
    };
    return { ok: true, status: 200, json, text: async () => '' };
  };
  const snapshot = await fetchOfficialCloudSnapshot({ credentialsPath: credentials, fetchImpl });
  assert.equal(snapshot.source, 'official-api');
  assert.equal(snapshot.orgId, 'org-one');
  assert.equal((snapshot.quota as any).weekly_percentage, 97);
  assert.deepEqual(snapshot.automations, [{ id: 'a1', name: 'nightly', enabled: true, kind: null, triggerTypes: ['schedule'], maxAcuLimit: null, invocationLimit: null, invocationLimitWindowSeconds: null, maxConcurrentRuns: null, lastInvocationAt: null, lastInvocationSuccess: null, canTurnOff: true }]);
  assert.equal(calls.some((url) => url.endsWith('/api/organizations')), true);
  assert.equal(calls.some((url) => url.endsWith('/api/org-one/billing/quota/usage')), true);
  assert.equal(calls.some((url) => url.endsWith('/api/org-one/automations')), true);
});

test('official cloud snapshot refuses to guess across multiple orgs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-official-cloud-orgs-'));
  const credentials = join(dir, 'credentials.toml');
  writeFileSync(credentials, 'windsurf_api_key = "fixture-key"\n');
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => [{ org_id: 'org-one' }, { org_id: 'org-two' }], text: async () => '' });
  await assert.rejects(fetchOfficialCloudSnapshot({ credentialsPath: credentials, fetchImpl }), /multiple organizations/);
});

test('cloud usage history does not mix quota counters across organizations', () => {
  const now = Date.parse('2026-01-02T00:00:00.000Z');
  const at = (hoursAgo: number) => new Date(now - hoursAgo * 3600_000).toISOString();
  const result = analyzeCloudUsageHistory([
    { at: at(4), orgId: 'org-one', quota: { weekly_percentage: 80 }, sessions: [] },
    { at: at(3), orgId: 'org-one', quota: { weekly_percentage: 90 }, sessions: [] },
    { at: at(2), orgId: 'org-two', quota: { weekly_percentage: 40 }, sessions: [] },
    { at: at(0), orgId: 'org-two', quota: { weekly_percentage: 41 }, sessions: [] },
  ], now);
  assert.equal(result.quotaBurn?.samples, 2);
  assert.equal(result.quotaBurn?.startPercentage, 40);
  assert.equal(result.quotaBurn?.deltaPercentage, 1);
});

test('official cloud history samples never reuse stale renderer session counters', () => {
  const sample = officialCloudHistorySnapshot({
    at: '2026-01-02T00:00:00.000Z',
    quota: { weekly_percentage: 80 },
    sessions: [{ uuid: 'stale-session', acuUsedIncludingChildren: 12 }],
  });
  assert.deepEqual(sample.sessions, []);
  assert.equal(sample.quota.weekly_percentage, 80);
});

test('cloud usage history attributes positive ACU deltas to sessions', () => {
  const now = Date.parse('2026-01-02T00:00:00.000Z');
  const at = (hoursAgo: number) => new Date(now - hoursAgo * 3600_000).toISOString();
  const entry = (hoursAgo: number, sessions: any[]) => ({ at: at(hoursAgo), sessions });
  const result = analyzeCloudUsageHistory([
    entry(30, [{ uuid: 'outside', acuUsedIncludingChildren: 100 }, { uuid: 'one', acuUsedIncludingChildren: 1 }]),
    entry(5, [
      { uuid: 'one', title: 'One', acuUsedIncludingChildren: null },
    ]),
    entry(4, [
      { uuid: 'one', title: 'One', acuUsedIncludingChildren: 10 },
      { uuid: 'two', title: 'Two', acuUsedIncludingChildren: 5 },
      { uuid: 'down', title: 'Down', acuUsedIncludingChildren: 9 },
      { uuid: 'reset', title: 'Reset', acuUsedIncludingChildren: 10 },
    ]),
    entry(2, [
      { uuid: 'one', title: 'One', acuUsedIncludingChildren: 14 },
      { uuid: 'two', title: 'Two', acuUsedIncludingChildren: 5 },
      { uuid: 'down', title: 'Down', acuUsedIncludingChildren: 7 },
      { uuid: 'reset', title: 'Reset', acuUsedIncludingChildren: 2 },
      { uuid: 'single', acuUsedIncludingChildren: 3 },
    ]),
    entry(0, [
      { uuid: 'one', title: 'One', acuUsedIncludingChildren: 18 },
      { uuid: 'two', title: 'Two', acuUsedIncludingChildren: 7 },
      { uuid: 'reset', title: 'Reset', acuUsedIncludingChildren: 12 },
    ]),
  ], now);
  const one = result.sessions.find((session) => session.uuid === 'one');
  assert.equal(one?.deltaAcu, 8);
  assert.equal(one?.observedHours, 4);
  assert.equal(one?.acuPerHour, 2);
  assert.equal(result.sessions.find((session) => session.uuid === 'two')?.deltaAcu, 2);
  assert.equal(result.sessions.find((session) => session.uuid === 'down')?.decreased, true);
  assert.equal(result.sessions.find((session) => session.uuid === 'reset')?.decreased, true);
  assert.equal(result.sessions.find((session) => session.uuid === 'reset')?.deltaAcu, 2);
  assert.equal(result.sessions.some((session) => session.uuid === 'single' || session.uuid === 'outside'), false);
  assert.equal(result.totalDeltaAcu, 10);
  assert.equal(result.totalAcuPerHour, 2.5);
  assert.equal(result.snapshotAgeMinutes, 0);
  assert.equal(result.snapshotStale, false);
  const stale = analyzeCloudUsageHistory([
    entry(4, [{ uuid: 'one', acuUsedIncludingChildren: 10 }]),
    entry(0, [{ uuid: 'one', acuUsedIncludingChildren: 11 }]),
  ], now + 36 * 60_000);
  assert.equal(stale.snapshotStale, true);
});

test('quota burn measures weekly percentage velocity without crossing resets', () => {
  const now = Date.parse('2026-01-02T00:00:00.000Z');
  const at = (hoursAgo: number) => new Date(now - hoursAgo * 3600_000).toISOString();
  const result = analyzeCloudUsageHistory([
    { at: at(30), quota: { weekly_percentage: 70 }, sessions: [] },
    { at: at(4), quota: { weekly_percentage: 80, weekly_reset_at: '2026-01-09T00:00:00.000Z' }, sessions: [] },
    { at: at(2), quota: { weekly_percentage: 83, weekly_reset_at: '2026-01-09T00:00:00.000Z' }, sessions: [] },
    { at: at(0), quota: { weekly_percentage: 86, weekly_reset_at: '2026-01-09T00:00:00.000Z' }, sessions: [] },
  ], now);
  assert.equal(result.quotaBurn?.samples, 3);
  assert.equal(result.quotaBurn?.deltaPercentage, 6);
  assert.equal(result.quotaBurn?.percentagePerHour, 1.5);
  assert.equal(result.quotaBurn?.decreased, false);
  assert.equal(result.quotaBurn?.projectedHoursToFull, 28 / 3);
  assert.equal(result.quotaBurn?.projectedExhaustionAt, new Date(now + (28 / 3) * 3600_000).toISOString());
  assert.equal(result.quotaBurn?.resetAt, '2026-01-09T00:00:00.000Z');
  const entries = [
    { at: at(4), quota: { weekly_percentage: 80, weekly_reset_at: '2026-01-09T00:00:00.000Z' }, sessions: [] },
    { at: at(0), quota: { weekly_percentage: 86, weekly_reset_at: '2026-01-09T00:00:00.000Z' }, sessions: [] },
  ];
  const elapsed = analyzeCloudUsageHistory(entries, now + 3600_000);
  assert.ok(Math.abs((elapsed.quotaBurn?.projectedHoursToFull ?? 0) - ((28 / 3) - 1)) < 1e-9);
  const expired = analyzeCloudUsageHistory(entries, now + 10 * 3600_000);
  assert.equal(expired.quotaBurn?.projectedHoursToFull, 0);
  const reset = analyzeCloudUsageHistory([
    { at: at(3), quota: { weekly_percentage: 90 }, sessions: [] },
    { at: at(2), quota: { weekly_percentage: 20 }, sessions: [] },
    { at: at(0), quota: { weekly_percentage: 25 }, sessions: [] },
  ], now);
  assert.equal(reset.quotaBurn?.decreased, true);
  assert.equal(reset.quotaBurn?.projectedHoursToFull, null);
  const resetFirst = analyzeCloudUsageHistory([
    { at: at(4), quota: { weekly_percentage: 80, weekly_reset_at: new Date(now + 2 * 3600_000).toISOString() }, sessions: [] },
    { at: at(0), quota: { weekly_percentage: 86, weekly_reset_at: new Date(now + 2 * 3600_000).toISOString() }, sessions: [] },
  ], now);
  assert.equal(resetFirst.quotaBurn?.projectedHoursToFull, null);
  const cycleNow = Date.parse('2026-01-04T00:00:00.000Z');
  const cycleAt = (hoursAgo: number) => new Date(cycleNow - hoursAgo * 3600_000).toISOString();
  const reboundAcrossReset = analyzeCloudUsageHistory([
    { at: cycleAt(3), quota: { weekly_percentage: 90, weekly_reset_at: '2026-01-03T22:00:00.000Z' }, sessions: [] },
    { at: cycleAt(2), quota: { weekly_percentage: 91 }, sessions: [] },
    { at: cycleAt(1.5), quota: { weekly_percentage: 94, weekly_reset_at: '2026-01-10T22:00:00.000Z' }, sessions: [] },
    { at: cycleAt(0), quota: { weekly_percentage: 95, weekly_reset_at: '2026-01-10T22:00:00.000Z' }, sessions: [] },
  ], cycleNow);
  assert.equal(reboundAcrossReset.quotaBurn?.samples, 2);
  assert.equal(reboundAcrossReset.quotaBurn?.deltaPercentage, 1);
  assert.equal(reboundAcrossReset.quotaBurn?.decreased, false);
  const missing = analyzeCloudUsageHistory([
    { at: at(2), quota: {}, sessions: [] },
    { at: at(0), quota: { weekly_percentage: null }, sessions: [] },
  ], now);
  assert.equal(missing.quotaBurn, null);
});

test('quota burn invariants hold across generated reset histories', () => {
  const random = (seed: number) => {
    let state = seed >>> 0;
    return () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 0x100000000;
    };
  };
  for (let seed = 1; seed <= 80; seed += 1) {
    const rand = random(seed);
    const now = Date.parse('2026-02-10T00:00:00.000Z');
    let resetMs = now + 2 * 24 * 3600_000;
    let value = Math.floor(rand() * 70);
    const entries = [];
    for (let index = 12; index >= 0; index -= 1) {
      if (index === 5 && rand() > 0.35) {
        resetMs += 7 * 24 * 3600_000;
        value = Math.floor(rand() * 25);
      } else {
        value = Math.min(100, value + Math.floor(rand() * 5));
      }
      entries.push({
        at: new Date(now - index * 90 * 60_000).toISOString(),
        quota: { weekly_percentage: value, weekly_reset_at: rand() > 0.08 ? new Date(resetMs).toISOString() : undefined },
        sessions: [],
      });
    }
    const burn = analyzeCloudUsageHistory(entries, now).quotaBurn;
    if (!burn) continue;
    assert.ok(Number.isFinite(burn.observedHours) && burn.observedHours > 0);
    assert.ok(Number.isFinite(burn.percentagePerHour));
    assert.ok(burn.projectedHoursToFull == null || (Number.isFinite(burn.projectedHoursToFull) && burn.projectedHoursToFull >= 0));
    if (burn.decreased || burn.deltaPercentage <= 0) assert.equal(burn.projectedHoursToFull, null);
    if (burn.projectedHoursToFull != null) assert.ok(Date.parse(burn.projectedExhaustionAt ?? '') <= now + 8 * 24 * 3600_000);
  }
});

test('cache keepalive only targets watched idle free-model sessions near cache expiry', () => {
  const nowSec = 1_000_000;
  const base = { id: 'cache-session', watching: true, priority: 50, model: 'swe-2-high', modelFree: true, assessment: { status: 'idle' }, tokens: 12000, last_node_at: nowSec - 280 };
  assert.equal(cacheKeepaliveDue(base, [], {}, nowSec), true);
  assert.equal(cacheKeepaliveDue({ ...base, watching: false }, [], {}, nowSec), false);
  assert.equal(cacheKeepaliveDue({ ...base, priority: 0 }, [], {}, nowSec), false);
  assert.equal(cacheKeepaliveDue({ ...base, model: 'paid-model', modelFree: false }, [], {}, nowSec), false);
  assert.equal(cacheKeepaliveDue({ ...base, assessment: { status: 'possibly_active' } }, [], {}, nowSec), false);
  assert.equal(cacheKeepaliveDue({ ...base, tokens: 2000 }, [], {}, nowSec), false);
  assert.equal(cacheKeepaliveDue({ ...base, last_node_at: nowSec - 60 }, [], {}, nowSec), false);
  assert.equal(cacheKeepaliveDue(base, [{ sessionId: 'cache-session', state: 'pending', reason: 'cache-keepalive' }], {}, nowSec), false);
  assert.equal(cacheKeepaliveDue(base, [], { sessions: { 'cache-session': { queuedAt: new Date(nowSec * 1000 - 60_000).toISOString() } } }, nowSec), false);
  assert.equal(cacheKeepaliveDue(base, [], { sessions: { 'cache-session': { queuedAt: new Date(nowSec * 1000 - 130_000).toISOString() } } }, nowSec), true);
});

test('cache keepalive safety gates hold across generated queue and state combinations', () => {
  const random = (seed: number) => {
    let state = seed >>> 0;
    return () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 0x100000000;
    };
  };
  const nowSec = 2_000_000;
  const isoAgo = (ms: number) => new Date(nowSec * 1000 - ms).toISOString();
  for (let seed = 1; seed <= 160; seed += 1) {
    const rand = random(seed);
    const pick = (items: any[]) => items[Math.floor(rand() * items.length)];
    const local: any = {
      id: `cache-${seed}`,
      watching: true,
      priority: 50,
      model: 'swe-2-high',
      modelFree: true,
      assessment: { status: 'idle' },
      tokens: 12000,
      last_node_at: nowSec - 280,
    };
    const violations = new Set<string>();
    const violationCount = Math.floor(rand() * 4);
    for (let index = 0; index < violationCount; index += 1) {
      const violation = pick(['watching', 'priority', 'model', 'status', 'tokens', 'fresh']);
      violations.add(violation);
      if (violation === 'watching') local.watching = false;
      if (violation === 'priority') local.priority = pick([0, -1]);
      if (violation === 'model') { local.model = pick(['paid-model', 'gpt-5', '']); local.modelFree = false; }
      if (violation === 'status') local.assessment = { status: pick(['possibly_active', 'active', 'needs_rescue', 'unknown']) };
      if (violation === 'tokens') local.tokens = pick([0, 4096, 8191]);
      if (violation === 'fresh') local.last_node_at = nowSec - pick([0, 60, 269]);
    }
    const queueItems = [];
    let suppressed = false;
    if (rand() < 0.35) {
      queueItems.push({ sessionId: local.id, reason: 'cache-keepalive', state: 'pending', createdAt: isoAgo(10_000) });
      suppressed = true;
    }
    if (rand() < 0.25) {
      const age = pick([10_000, 119_999, 120_000, 130_000]);
      queueItems.push({ sessionId: local.id, reason: 'cache-keepalive', state: 'sent', sentAt: isoAgo(age) });
      if (age < 120_000) suppressed = true;
    }
    if (rand() < 0.2) queueItems.push({ sessionId: local.id, reason: 'rescue', state: 'pending', createdAt: isoAgo(10_000) });
    if (rand() < 0.2) queueItems.push({ sessionId: `other-${seed}`, reason: 'cache-keepalive', state: 'pending', createdAt: isoAgo(10_000) });
    let state = {};
    if (rand() < 0.5) {
      const age = pick([10_000, 119_999, 120_000, 130_000]);
      state = { sessions: { [local.id]: { queuedAt: isoAgo(age) } } };
      if (age < 120_000) suppressed = true;
    }
    const due = cacheKeepaliveDue(local, queueItems, state, nowSec);
    const hardConstraintViolated = violations.size > 0;
    if (hardConstraintViolated || suppressed) assert.equal(due, false, `seed ${seed} violations ${[...violations].join(',')} suppressed ${suppressed}`);
    if (!hardConstraintViolated && !suppressed) assert.equal(due, true, `seed ${seed} should be due`);
    if (due) {
      assert.equal(local.watching, true);
      assert.ok(local.priority > 0);
      assert.equal(local.modelFree, true);
      assert.ok(['idle', 'at_risk'].includes(local.assessment?.status));
      assert.ok(local.tokens >= 8192);
      assert.ok(nowSec - local.last_node_at >= 270);
    }
  }
});

test('cache keeper middleware is explicit, builtin, and off by default', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-cache-mw-'));
  const host = new MiddlewareHost(dir, join(dir, 'config.json'));
  await host.load();
  const item = host.list().find((m) => m.id === 'cache-keeper');
  assert.equal(item?.builtin, true);
  assert.match(item?.description ?? '', /experimental/);
  assert.equal(item?.ui?.statusItems?.[0]?.text, 'cache keepalive off');
});

test('middleware host loads user hooks and lets them rewrite prompts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-mw-'));
  writeFileSync(join(dir, 'rewrite.mjs'), 'export default { description: "test", onPrompt(input) { return { text: input.text + "!" }; } };\n');
  const host = new MiddlewareHost(dir, join(dir, 'config.json'));
  await host.load();
  assert.equal(host.list().find((m) => m.id === 'rewrite')?.apiVersion, DEVINPLUS_API_VERSION);
  const result = await host.beforePrompt({ sessionId: 's', text: 'hello' }, 'test');
  assert.equal(result.text, 'hello!');
});

test('middleware host blocks dangerous actions when a hook returns block', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-mw-'));
  writeFileSync(join(dir, 'guard.mjs'), 'export default { onAction(action) { if (action.type === "session/delete") return { block: "protected" }; } };\n');
  const host = new MiddlewareHost(dir, join(dir, 'config.json'));
  await host.load();
  await assert.rejects(host.beforeAction({ type: 'session/delete', sessionId: 's' }, 'test'), /protected/);
});

test('middleware tick is controlled and isolated per module', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-mw-tick-'));
  writeFileSync(join(dir, 'tick.mjs'), 'export default { onTick() { globalThis.__devinppTickTest = (globalThis.__devinppTickTest || 0) + 1; } };\n');
  writeFileSync(join(dir, 'bad.mjs'), 'export default { onTick() { throw new Error("boom"); } };\n');
  writeFileSync(join(dir, 'slow.mjs'), 'export default { async onTick() { await new Promise((resolve) => { globalThis.__devinppSlowTickResolve = resolve; }); } };\n');
  const previousTimeout = process.env.DEVINPP_MIDDLEWARE_TICK_TIMEOUT_MS;
  process.env.DEVINPP_MIDDLEWARE_TICK_TIMEOUT_MS = '100';
  try {
    const host = new MiddlewareHost(dir, join(dir, 'config.json'));
    await host.load();
    const before = (globalThis as any).__devinppTickTest || 0;
    await host.tick('test');
    assert.equal(((globalThis as any).__devinppTickTest || 0) - before, 1);
    assert.match(host.list().find((m) => m.id === 'bad')?.lastTickError ?? '', /boom/);
    assert.match(host.list().find((m) => m.id === 'slow')?.lastTickError ?? '', /timed out/);
    await host.tick('test');
    assert.equal(host.list().find((m) => m.id === 'slow')?.tickSkipped, true);
    assert.equal(((globalThis as any).__devinppTickTest || 0) - before, 2);
  } finally {
    (globalThis as any).__devinppSlowTickResolve?.();
    delete (globalThis as any).__devinppSlowTickResolve;
    if (previousTimeout == null) delete process.env.DEVINPP_MIDDLEWARE_TICK_TIMEOUT_MS;
    else process.env.DEVINPP_MIDDLEWARE_TICK_TIMEOUT_MS = previousTimeout;
  }
});

test('middleware can be disabled persistently without deleting the module', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-mw-'));
  writeFileSync(join(dir, 'rewrite.mjs'), 'export default { onPrompt(input) { return { text: "rewritten" }; } };\n');
  const host = new MiddlewareHost(dir, join(dir, 'config.json'));
  await host.load();
  host.setEnabled('rewrite', false);
  const result = await host.beforePrompt({ sessionId: 's', text: 'original' }, 'test');
  assert.equal(result.text, 'original');
});

test('bookmarks are durable and removable without touching sessions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-bookmarks-'));
  const path = join(dir, 'bookmarks.json');
  const bookmark = addBookmark('s1', '中断前完成 1-30', undefined, path);
  assert.equal(readBookmarks(path).length, 1);
  assert.equal(readBookmarks(path)[0].note, '中断前完成 1-30');
  assert.equal(removeBookmark(bookmark.id, path), true);
  assert.equal(readBookmarks(path).length, 0);
});

test('webhook posts platform-shaped text without exposing the secret URL', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-webhook-'));
  const configPath = join(dir, 'config.json');
  saveWebhookConfig({ kind: 'wecom' }, configPath);
  const received: any[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      received.push(JSON.parse(body));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as any;
  const url = `http://127.0.0.1:${address.port}/secret-token-path`;
  saveWebhookConfig({ kind: 'wecom', url }, configPath);
  const result = await sendWebhookNotification('成本告警', '周额度 80%', { key: 'test' }, configPath);
  server.close();
  assert.equal(result.sent, true);
  assert.equal(received[0].msgtype, 'text');
  assert.match(received[0].text.content, /成本告警/);
  assert.equal(readWebhookConfig(configPath).kind, 'wecom');
  assert.equal(redactWebhookUrl(url)?.includes('secret-token-path'), false);
});

test('rescue queue is idempotent for the same pending session prompt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-queue-'));
  const path = join(dir, 'queue.json');
  const first = addQueueItem(path, 's1', 'continue');
  const second = addQueueItem(path, 's1', 'continue');
  assert.equal(second.id, first.id);
  assert.equal(readQueue(path).length, 1);
});

test('future high-priority queue items do not starve dispatchable work', () => {
  const now = Date.parse('2026-12-03T22:00:00.000Z');
  const item = (id: string, priority: number, dueAt?: string, state: 'pending' | 'sent' | 'failed' | 'cancelled' = 'pending') => ({
    id,
    sessionId: 's',
    text: id,
    state,
    createdAt: '2026-12-03T21:00:00.000Z',
    priority,
    ...(dueAt ? { dueAt } : {}),
  });
  for (let seed = 0; seed < 80; seed += 1) {
    const futureMinutes = 5 + (seed % 120);
    const dueMinutesAgo = 1 + (seed % 30);
    const noise = seed % 3 === 0 ? [item(`sent-${seed}`, 100, undefined, 'sent')] : seed % 3 === 1 ? [item(`cancelled-${seed}`, 90, undefined, 'cancelled')] : [];
    const selected = nextDispatchableQueueItem([
      item(`future-${seed}`, 100, new Date(now + futureMinutes * 60_000).toISOString()),
      ...noise,
      item(`due-${seed}`, 10, new Date(now - dueMinutesAgo * 60_000).toISOString()),
    ], now);
    assert.equal(selected?.id, `due-${seed}`);
  }
  assert.equal(nextDispatchableQueueItem([item('future-only', 100, new Date(now + 60_000).toISOString())], now), undefined);
});

test('queue cancellation is durable and scoped', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-queue-cancel-'));
  const path = join(dir, 'queue.json');
  const first = addQueueItem(path, 's1', 'continue one');
  const second = addQueueItem(path, 's2', 'continue two');
  writeQueue(path, [...readQueue(path), { id: 'q-sent', sessionId: 's1', text: 'done', state: 'sent', createdAt: new Date().toISOString() }]);
  const byId = cancelQueueItems(path, { id: first.id });
  assert.equal(byId.length, 1);
  assert.equal(readQueue(path).find((q) => q.id === first.id)?.state, 'cancelled');
  assert.equal(readQueue(path).find((q) => q.id === second.id)?.state, 'pending');
  const bySession = cancelQueueItems(path, { sessionId: 's2' });
  assert.equal(bySession.length, 1);
  assert.equal(readQueue(path).find((q) => q.id === 'q-sent')?.state, 'sent');
});

test('queue dispatch CLI skips future items instead of starving due work', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-queue-dispatch-due-'));
  const queuePath = join(dir, 'queue.json');
  const now = Date.now();
  writeQueue(queuePath, [
    { id: 'future-high', sessionId: 's-cli', text: 'future', state: 'pending', createdAt: new Date(now - 10_000).toISOString(), priority: 100, dueAt: new Date(now + 60_000).toISOString() },
    { id: 'due-low', sessionId: 's-cli', text: 'due', state: 'pending', createdAt: new Date(now - 20_000).toISOString(), priority: 10, dueAt: new Date(now - 1_000).toISOString() },
  ]);
  const cli = join(process.cwd(), 'src/cli.ts');
  const res = spawnSync(process.execPath, [cli, 'queue', 'dispatch', 's-cli', `--queue=${queuePath}`], { env: { ...process.env, HOME: dir }, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /dry run: would send due-low/);
});

test('queue cancel CLI persists cancellation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-queue-cancel-cli-'));
  const queuePath = join(dir, 'queue.json');
  const cli = join(process.cwd(), 'src/cli.ts');
  const env = { ...process.env, HOME: dir };
  const added = spawnSync(process.execPath, [cli, 'queue', 'add', 's-cli', 'continue work', `--queue=${queuePath}`], { env, encoding: 'utf8' });
  assert.equal(added.status, 0, added.stderr);
  const id = readQueue(queuePath)[0]?.id;
  const cancelled = spawnSync(process.execPath, [cli, 'queue', 'cancel', `--id=${id}`, `--queue=${queuePath}`], { env, encoding: 'utf8' });
  assert.equal(cancelled.status, 0, cancelled.stderr);
  assert.match(cancelled.stdout, new RegExp(`cancelled ${id}`));
  const listed = spawnSync(process.execPath, [cli, 'queue', 'list', `--queue=${queuePath}`], { env, encoding: 'utf8' });
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /^cancelled\t/m);
});

test('desktop rate-limit notice queues recovery only for resolvable resumable sessions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-desktop-rl-'));
  const queuePath = join(dir, 'queue.json');
  const priorities = { 'held-a': 50, 'idle-b': 50, 'zero-c': 0, 'uuid-d': 60, 'paid-e': 50 };
  const locals = [
    { id: 'held-a', title: 'Alpha work', lockOwner: 'external', modelFree: true, assessment: { status: 'working' }, last_activity_at: 1000 },
    { id: 'idle-b', title: 'Beta done', lockOwner: 'external', modelFree: true, assessment: { status: 'idle' }, last_activity_at: 900 },
    { id: 'zero-c', title: 'Gamma', lockOwner: 'external', modelFree: true, assessment: { status: 'needs_rescue' }, last_activity_at: 950 },
    { id: 'uuid-d', title: 'Delta', lockOwner: null, modelFree: true, assessment: { status: 'idle' }, last_activity_at: 800 },
    { id: 'paid-e', title: 'Epsilon', lockOwner: 'external', modelFree: false, assessment: { status: 'working' }, last_activity_at: 990 },
  ];
  const nowSec = 1100;
  assert.deepEqual(desktopRateLimitRecoveryTargets({ sessionId: 'held-a', locals, priorities, nowSec }), ['held-a']);
  assert.deepEqual(desktopRateLimitRecoveryTargets({ sessionId: 'zero-c', locals, priorities, nowSec }), []);
  assert.deepEqual(desktopRateLimitRecoveryTargets({ sessionId: 'ghost', locals, priorities, nowSec }), []);
  assert.deepEqual(desktopRateLimitRecoveryTargets({ sessionId: 'held-a', locals, priorities, pendingSessionIds: new Set(['held-a']), nowSec }), []);
  assert.deepEqual(desktopRateLimitRecoveryTargets({ sessionUuid: 'u-9', cloudSessions: [{ uuid: 'u-9', title: 'Delta' }], locals, priorities, nowSec }), ['uuid-d']);
  assert.deepEqual(desktopRateLimitRecoveryTargets({ sessionUuid: 'u-9', cloudSessions: [{ uuid: 'u-9', title: 'No match' }], locals, priorities, nowSec }), ['held-a']);
  assert.deepEqual(desktopRateLimitRecoveryTargets({ locals, priorities, nowSec }), ['held-a']);
  assert.deepEqual(desktopRateLimitRecoveryTargets({ locals, priorities, nowSec: 1000 + 7 * 3600 }), []);
  const dueAt = new Date(Date.now() + 60_000).toISOString();
  queueDesktopRateLimitRecovery(queuePath, ['held-a'], 'free-model rate limit reported by Devin Desktop', dueAt, priorities);
  const items = readQueue(queuePath);
  assert.equal(items.length, 1);
  assert.equal(items[0].sessionId, 'held-a');
  assert.equal(items[0].state, 'pending');
  assert.equal(items[0].reason, 'desktop-cooldown');
  assert.equal(items[0].dueAt, dueAt);
  assert.equal(items[0].priority, 50);
  assert.match(items[0].text, /Continue the previous task/);
  assert.match(items[0].text, /Devin Desktop/);
  const pendingIds = new Set(readQueue(queuePath).filter((q) => q.state === 'pending').map((q) => q.sessionId));
  assert.deepEqual(desktopRateLimitRecoveryTargets({ locals, priorities, pendingSessionIds: pendingIds, nowSec }), []);
});

test('rescue session load never steals ownership without explicit force', async () => {
  const calls: string[] = [];
  const locked = {
    sessionLoad(id: string) { calls.push(`load:${id}`); return Promise.reject(new Error("-32015: Session 'x' is already open in another process (PID 1). Close the other instance before opening it here.")); },
    closeSession(id: string, opts?: { force?: boolean }) { calls.push(`close:${id}:${opts?.force === true}`); return Promise.resolve({}); },
  };
  await assert.rejects(loadSessionTakingOwnership(locked as any, 'x', '/tmp'), /already open in another process/);
  assert.deepEqual(calls, ['load:x']);
  calls.length = 0;
  await assert.rejects(loadSessionTakingOwnership(locked as any, 'x', '/tmp', { force: true }), /already open in another process/);
  assert.deepEqual(calls, ['close:x:true', 'load:x']);
});

test('rescue session load only force-closes under explicit force', async () => {
  const calls: string[] = [];
  const failOnce = {
    sessionLoad(id: string) { calls.push(`load:${id}`); return Promise.reject(new Error('boom')); },
    closeSession(id: string, opts?: { force?: boolean }) { calls.push(`close:${id}:${opts?.force === true}`); return Promise.resolve({}); },
  };
  await assert.rejects(loadSessionTakingOwnership(failOnce as any, 'x', '/tmp'), /boom/);
  assert.deepEqual(calls, ['load:x']);
  calls.length = 0;
  const healthy = {
    sessionLoad(id: string) { calls.push(`load:${id}`); return Promise.resolve({ sessionId: id }); },
    closeSession(id: string, opts?: { force?: boolean }) { calls.push(`close:${id}:${opts?.force === true}`); return Promise.resolve({}); },
  };
  await loadSessionTakingOwnership(healthy as any, 'x', '/tmp', { force: true });
  assert.deepEqual(calls, ['close:x:true', 'load:x']);
});

test('watcher lock backoff detects external ownership and persists until expiry', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-watchlock-'));
  assert.equal(watchLockBackoffMs('error: session/load timed out'), 0);
  assert.ok(watchLockBackoffMs("error: -32015: Session 'x' is already open in another process (PID 1). Close the other instance before opening it here.") > 0);
  assert.equal(watchLockUntil(dir, 's1'), 0);
  recordWatchLock(dir, 's1', Date.now() + 600_000);
  assert.ok(watchLockUntil(dir, 's1') > Date.now());
  recordWatchLock(dir, 's2', Date.now() - 1_000);
  assert.equal(watchLockUntil(dir, 's2'), 0);
});

test('injected runtime defines the desktop rate-limit parser and posts session identity', () => {
  assert.match(HUD_PAYLOAD, /function parseRateLimitNotificationText/);
  assert.match(HUD_PAYLOAD, /payload\.sessionId = localId/);
  assert.match(HUD_PAYLOAD, /foregroundLocalSessionId/);
});

test('cancelled auto rescue stays suppressed until newer session activity', () => {
  const cancelledAt = '2026-12-02T20:00:00.000Z';
  const item = { id: 'q', sessionId: 's', text: 'x', state: 'cancelled' as const, createdAt: cancelledAt, cancelledAt };
  assert.equal(cancelledItemBlocksAutoRescue(item, Math.floor(Date.parse(cancelledAt) / 1000)), true);
  assert.equal(cancelledItemBlocksAutoRescue(item, Math.floor(Date.parse(cancelledAt) / 1000) - 10), true);
  assert.equal(cancelledItemBlocksAutoRescue(item, Math.floor(Date.parse(cancelledAt) / 1000) + 10), false);
});

test('queue cancellation before dispatch prompt prevents model burn', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-queue-cancel-race-'));
  const queuePath = join(dir, 'queue.json');
  const promptFile = join(dir, 'prompt.txt');
  const loadMarkFile = join(dir, 'load-mark.txt');
  const item = addQueueItem(queuePath, 'fake-session', 'Continue the previous task');
  const child = spawn(process.execPath, [
    join(process.cwd(), 'src/cli.ts'),
    'queue',
    'dispatch',
    'fake-session',
    `--queue=${queuePath}`,
    `--out=${join(dir, 'fake.jsonl')}`,
    '--yes',
    `--bin=${join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs')}`,
  ], {
    env: { ...process.env, HOME: dir, DEVINPP_FAKE_PROMPT_FILE: promptFile, DEVINPP_FAKE_LOAD_MARK_FILE: loadMarkFile, DEVINPP_FAKE_SLOW_LOAD_MS: '500' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const loadDeadline = Date.now() + 5000;
  while (!existsSync(loadMarkFile) && Date.now() < loadDeadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(existsSync(loadMarkFile), true, output);
  assert.equal(cancelQueueItems(queuePath, { id: item.id }).length, 1);
  const exitCode = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(exitCode, 0, output);
  assert.match(output, /no rescue prompt sent/);
  assert.equal(existsSync(promptFile), false, output);
  assert.equal(readQueue(queuePath).find((q) => q.id === item.id)?.state, 'cancelled');
});

test('probe records binary startup failure instead of throwing away state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-probe-error-'));
  const probe = await runRateLimitProbe({ ledgerDir: dir, cwd: process.cwd(), bin: join(dir, 'missing-devin-bin') });
  assert.equal(probe.state, 'error');
  assert.equal(Boolean(probe.error), true);
  assert.equal(Boolean(probe.nextProbeAt), true);
  assert.equal(JSON.parse(readFileSync(join(dir, 'rate-limit-probe.json'), 'utf8')).state, 'error');
});

test('proof matrix requires behavior evidence rather than configuration presence', () => {
  const proofs = buildProofs({
    usageSessions: [{ id: 's', avgTps: 10, incompleteCoverage: false, context: { compactionCompleted: 1, postCompactionCompleteTurns: 1, postCompactionOutputTokens: 120 } }],
    queue: [{ id: 'q1', state: 'sent', proof: { stopReason: 'end_turn', outputTokens: 42, model: 'swe-2-high', speed: 'standard' } }],
    probe: { state: 'available', proof: 'exact-output-ok', at: new Date().toISOString(), policy: { model: 'swe-2-high', speed: 'standard' } },
    policy: { masterSwitch: true, mode: 'enforce', allowedModels: ['swe-2-high'] },
    injectorState: 'live',
    cloud: { at: new Date().toISOString(), quota: { weekly_percentage: 10 }, sessions: [{}] },
    service: { installed: true, running: true },
    notificationKeys: 1,
    cloudActions: [{ status: 'done' }],
    exports: [{ valid: true, sessionId: 's', exportedAt: new Date().toISOString(), ledger: 1 }],
    ruleLoaded: true,
  });
  assert.equal(proofs.every((p) => p.status === 'pass'), true, JSON.stringify(proofs, null, 2));
  const weak = buildProofs({
    usageSessions: [], queue: [], probe: { state: 'available' }, policy: { masterSwitch: true, mode: 'enforce', allowedModels: [] }, injectorState: 'detached', cloud: null, service: { installed: false, running: false }, notificationKeys: 0, cloudActions: [], ruleLoaded: false,
  });
  assert.equal(weak.find((p) => p.id === 'cost-guard')?.status, 'warn');
  assert.equal(weak.find((p) => p.id === 'desktop-injection')?.status, 'unknown');
});

test('probe freshness is point-in-time evidence rather than a permanent availability claim', () => {
  const now = Date.parse('2026-01-01T00:10:00.000Z');
  assert.equal(probeFreshness({ state: 'available', at: '2026-01-01T00:09:30.000Z' }, now), 'fresh');
  assert.equal(probeFreshness({ state: 'available', at: '2026-01-01T00:08:59.000Z' }, now), 'stale');
  assert.equal(probeFreshness({ state: 'limited', at: '2026-01-01T00:09:00.000Z', nextProbeAt: '2026-01-01T00:10:30.000Z' }, now), 'fresh');
  assert.equal(probeFreshness({ state: 'limited', at: '2026-01-01T00:08:00.000Z', nextProbeAt: '2026-01-01T00:09:30.000Z' }, now), 'stale');
  assert.equal(probeFreshness({}, now), 'unknown');
});

test('compaction completion requires an explicit terminal result', () => {
  assert.equal(compactionTerminal({ status: 'started' }), false);
  assert.equal(compactionTerminal({ status: 'in_progress' }), false);
  assert.equal(compactionTerminal({ status: 'mystery' }), false);
  assert.equal(compactionTerminal({ status: 'completed' }), true);
  assert.equal(compactionTerminal({ success: true }), true);
  assert.equal(compactionFailed({ status: 'failed' }), true);
  assert.equal(compactionFailed({ status: 'completed' }), false);
});

test('probe only reports available after exact OK output', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-probe-exact-'));
  const probe = await runRateLimitProbe({ ledgerDir: dir, cwd: process.cwd(), bin: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs') });
  assert.equal(probe.state, 'available');
  assert.equal(probe.proof, 'exact-output-ok');
  assert.equal(probe.policy?.model, 'swe-2-high');
  assert.equal(probe.policy?.speed, 'standard');
  assert.equal(probe.probesInSession, 1);
});


test('probe does not count a cancelled or empty prompt as available', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-probe-cancelled-'));
  const priorStop = process.env.DEVINPP_FAKE_STOP_REASON;
  process.env.DEVINPP_FAKE_STOP_REASON = 'cancelled';
  try {
    const probe = await runRateLimitProbe({ ledgerDir: dir, cwd: process.cwd(), bin: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs') });
    assert.equal(probe.state, 'error');
    assert.match(probe.error ?? '', /did not complete cleanly/);
  } finally {
    if (priorStop == null) delete process.env.DEVINPP_FAKE_STOP_REASON;
    else process.env.DEVINPP_FAKE_STOP_REASON = priorStop;
  }
});




test('lifecycle notification candidates cover active rate-limit waits and only fresh queue outcomes', () => {
  const now = Date.parse('2026-12-02T22:00:00Z');
  const candidates = lifecycleNotificationCandidates([
    { id: 'pending-1', sessionId: 's1', state: 'pending', createdAt: '2026-12-02T21:59:00Z' },
    { id: 'sent-1', sessionId: 's1', state: 'sent', sentAt: '2026-12-02T21:59:30Z', proof: { stopReason: 'end_turn', outputTokens: 20 } },
    { id: 'old-sent', sessionId: 's2', state: 'sent', sentAt: '2026-12-02T20:00:00Z', proof: { stopReason: 'end_turn', outputTokens: 20 } },
    { id: 'failed-after-wait', sessionId: 's3', state: 'failed', createdAt: '2026-12-02T20:00:00Z', failedAt: '2026-12-02T21:59:40Z', error: 'dispatch failed' },
  ], { state: 'limited', resetAt: '2026-12-02T22:05:00Z' }, now);
  assert.equal(candidates.filter((c) => c.key.startsWith('probe-limited:')).length, 1);
  assert.equal(candidates.filter((c) => c.key.startsWith('queue-sent:sent-1:')).length, 1);
  assert.equal(candidates.some((c) => c.key.includes('old-sent')), false);
  assert.equal(candidates.filter((c) => c.key.startsWith('queue-failed:failed-after-wait:')).length, 1);
});




test('cooldown detection does not treat arbitrary numeric request ids as rate-limit evidence', () => {
  const alerts = detectCooldown([{ type: 'notification', at: '2026-12-02T20:56:26.444Z', data: { id: 429, message: 'ordinary request finished' } }]);
  assert.equal(alerts.length, 0);
  const real = detectCooldown([{ type: 'notification', at: '2026-12-02T20:56:26.444Z', data: { error: { code: 429, message: 'model_cooldown free model rate limit' } } }]);
  assert.equal(real.length, 1);
});

test('probe prompt deadline bounds a hung probe and releases its lock', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-probe-hung-'));
  const priorHang = process.env.DEVINPP_FAKE_HANG_PROMPT;
  const priorTimeout = process.env.DEVINPP_PROBE_PROMPT_TIMEOUT_MS;
  process.env.DEVINPP_FAKE_HANG_PROMPT = '1';
  process.env.DEVINPP_PROBE_PROMPT_TIMEOUT_MS = '100';
  try {
    const probe = await runRateLimitProbeExclusive({ ledgerDir: dir, cwd: process.cwd(), bin: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs') });
    assert.equal(probe.state, 'error');
    assert.match(probe.error ?? '', /probe prompt timed out/);
    assert.equal(existsSync(join(dir, 'rate-limit-probe.lock')), false);
  } finally {
    if (priorHang == null) delete process.env.DEVINPP_FAKE_HANG_PROMPT;
    else process.env.DEVINPP_FAKE_HANG_PROMPT = priorHang;
    if (priorTimeout == null) delete process.env.DEVINPP_PROBE_PROMPT_TIMEOUT_MS;
    else process.env.DEVINPP_PROBE_PROMPT_TIMEOUT_MS = priorTimeout;
  }
});

test('probe preserves async cooldown evidence when the prompt does not complete cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-probe-cooldown-cancelled-'));
  const priorLimited = process.env.DEVINPP_FAKE_LIMITED;
  const priorStop = process.env.DEVINPP_FAKE_STOP_REASON;
  process.env.DEVINPP_FAKE_LIMITED = 'notify';
  process.env.DEVINPP_FAKE_STOP_REASON = 'cancelled';
  try {
    const probe = await runRateLimitProbe({ ledgerDir: dir, cwd: process.cwd(), bin: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs') });
    assert.equal(probe.state, 'limited');
    assert.equal(Boolean(Date.parse(probe.resetAt ?? '')), true);
  } finally {
    if (priorLimited == null) delete process.env.DEVINPP_FAKE_LIMITED;
    else process.env.DEVINPP_FAKE_LIMITED = priorLimited;
    if (priorStop == null) delete process.env.DEVINPP_FAKE_STOP_REASON;
    else process.env.DEVINPP_FAKE_STOP_REASON = priorStop;
  }
});

test('probe retires an unloadable internal session before replacing it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-probe-retire-load-'));
  writeProbeState(dir, { sessionId: 'old-probe', at: new Date().toISOString(), state: 'available', probesInSession: 1 });
  const priorFail = process.env.DEVINPP_FAKE_FAIL_LOAD_IDS;
  const priorNew = process.env.DEVINPP_FAKE_NEW_SESSION_ID;
  process.env.DEVINPP_FAKE_FAIL_LOAD_IDS = 'old-probe';
  process.env.DEVINPP_FAKE_NEW_SESSION_ID = 'replacement-probe';
  try {
    const probe = await runRateLimitProbe({ ledgerDir: dir, cwd: process.cwd(), bin: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs') });
    assert.equal(probe.sessionId, 'replacement-probe');
    assert.deepEqual(probe.retiredSessionIds, ['old-probe']);
  } finally {
    if (priorFail == null) delete process.env.DEVINPP_FAKE_FAIL_LOAD_IDS;
    else process.env.DEVINPP_FAKE_FAIL_LOAD_IDS = priorFail;
    if (priorNew == null) delete process.env.DEVINPP_FAKE_NEW_SESSION_ID;
    else process.env.DEVINPP_FAKE_NEW_SESSION_ID = priorNew;
  }
});

test('probe rotates its internal session after twenty probes to bound context growth', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-probe-rotate-'));
  writeProbeState(dir, { sessionId: 'old-probe', at: new Date().toISOString(), state: 'available', probesInSession: 20 });
  const prior = process.env.DEVINPP_FAKE_NEW_SESSION_ID;
  process.env.DEVINPP_FAKE_NEW_SESSION_ID = 'new-probe';
  try {
    const probe = await runRateLimitProbe({ ledgerDir: dir, cwd: process.cwd(), bin: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs') });
    assert.equal(probe.sessionId, 'new-probe');
    assert.equal(probe.probesInSession, 1);
    assert.deepEqual(probe.retiredSessionIds, ['old-probe']);
  } finally {
    if (prior == null) delete process.env.DEVINPP_FAKE_NEW_SESSION_ID;
    else process.env.DEVINPP_FAKE_NEW_SESSION_ID = prior;
  }
});

test('desktop notification evidence does not postpone the same cooldown repeatedly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-desktop-notice-'));
  const text = 'Reached free model rate limit. Try again in 90 seconds.';
  const firstAt = new Date(Date.now() + 90_000).toISOString();
  const first = recordDesktopRateLimit(dir, { resetAt: firstAt, evidence: text });
  const secondAt = new Date(Date.now() + 95_000).toISOString();
  const second = recordDesktopRateLimit(dir, { resetAt: secondAt, evidence: text });
  assert.equal(second.resetAt, first.resetAt);
  assert.equal(Date.parse(second.resetAt!), Date.parse(firstAt));
});

test('stale desktop notification evidence cannot overwrite a fresh available probe', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-desktop-stale-notice-'));
  const text = 'Reached free model rate limit. Try again in 90 seconds.';
  recordDesktopRateLimit(dir, { resetAt: new Date(Date.now() + 90_000).toISOString(), evidence: text });
  writeProbeState(dir, { state: 'available', at: new Date().toISOString(), proof: 'fresh probe' });
  const repeated = recordDesktopRateLimit(dir, { resetAt: new Date(Date.now() + 95_000).toISOString(), evidence: text });
  assert.equal(repeated.state, 'available');
  assert.equal(repeated.proof, 'fresh probe');
});

test('concurrent CLI probes share a cross-process lock instead of burning duplicate prompts', { timeout: 10_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-probe-lock-'));
  const countFile = join(dir, 'prompt-count');
  const env = {
    ...process.env,
    HOME: dir,
    DEVINPP_LEDGER_DIR: join(dir, 'ledger'),
    DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
    DEVINPP_FAKE_PROMPT_COUNT_FILE: countFile,
  };
  const runProbe = () => new Promise<{ code: number | null; output: string }>((resolve) => {
    const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'probe', '--yes'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    child.on('close', (code) => resolve({ code, output }));
  });
  const results = await Promise.all([runProbe(), runProbe()]);
  assert.deepEqual(results.map((r) => r.code), [0, 0], results.map((r) => r.output).join('\n'));
  assert.equal(readFileSync(countFile, 'utf8').trim().split('\n').filter(Boolean).length, 1);
});

test('probe treats wrong output as an error instead of availability', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-probe-wrong-'));
  const prior = process.env.DEVINPP_FAKE_OUTPUT;
  process.env.DEVINPP_FAKE_OUTPUT = 'not ok';
  try {
    const probe = await runRateLimitProbe({ ledgerDir: dir, cwd: process.cwd(), bin: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs') });
    assert.equal(probe.state, 'error');
    assert.match(probe.error ?? '', /output mismatch/);
  } finally {
    if (prior == null) delete process.env.DEVINPP_FAKE_OUTPUT;
    else process.env.DEVINPP_FAKE_OUTPUT = prior;
  }
});

test('queue dispatch rate-limit failure stays pending with a future retry instead of permanent failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-queue-rate-limit-'));
  const queuePath = join(dir, 'queue.json');
  const fixture = join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs');
  const item = addQueueItem(queuePath, 'fake-session', 'Reply with exactly: OK');
  const result = spawnSync(process.execPath, ['src/cli.ts', 'queue', 'dispatch', 'fake-session', `--queue=${queuePath}`, `--out=${join(dir, 'fake.jsonl')}`, '--yes', `--bin=${fixture}`], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, DEVINPP_FAKE_LIMITED: '1' } });
  assert.notEqual(result.status, 0);
  const after = readQueue(queuePath).find((q) => q.id === item.id);
  assert.ok(after);
  assert.equal(after.state, 'pending');
  assert.equal(after.attempts, 1);
  assert.ok(Date.parse(after.dueAt ?? '') > Date.now() - 1000);
  assert.equal(after.promptStartedAt, undefined);
  assert.equal(cancelQueueItems(queuePath, { id: item.id }).length, 1);
});

test('queue dispatch on an externally locked session defers instead of stealing or failing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-queue-locked-'));
  const queuePath = join(dir, 'queue.json');
  const fixture = join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs');
  const item = addQueueItem(queuePath, 'locked-session', 'Continue the previous task');
  const result = spawnSync(process.execPath, ['src/cli.ts', 'queue', 'dispatch', 'locked-session', `--queue=${queuePath}`, `--out=${join(dir, 'fake.jsonl')}`, '--yes', `--bin=${fixture}`], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, HOME: dir, DEVINPP_FAKE_LOCK_LOAD_IDS: 'locked-session' } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /deferred/);
  const after = readQueue(queuePath).find((q) => q.id === item.id);
  assert.ok(after);
  assert.equal(after.state, 'pending');
  assert.equal(after.attempts, 1);
  const dueMs = Date.parse(after.dueAt ?? '');
  assert.ok(dueMs > Date.now() + 14 * 60_000 && dueMs < Date.now() + 16 * 60_000, `dueAt ${after.dueAt} is ~15min out`);
  assert.equal(after.promptStartedAt, undefined);
  assert.equal(cancelQueueItems(queuePath, { id: item.id }).length, 1);
});

test('probe backoff never hot-loops on an already-past reset', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  const due = Date.parse(probeBackoffAt({ state: 'limited', resetAt: '2025-12-31T23:59:59Z' }, 600_000, now));
  assert.equal(due - now >= 30_000, true);
});

test('watcher turns cooldown into a durable scheduled rescue', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-rescue-'));
  const promptFile = join(dir, 'prompt.txt');
  const out = join(dir, 'ledger.jsonl');
  const queuePath = join(dir, 'queue.json');
  const child = spawn(process.execPath, [
    join(process.cwd(), 'src/cli.ts'),
    'watch',
    'fake-session',
    `--bin=${join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs')}`,
    `--out=${out}`,
    `--queue=${queuePath}`,
    '--auto-rescue',
  ], { env: { ...process.env, HOME: dir, DEVINPP_FAKE_PROMPT_FILE: promptFile, DEVINPP_FAKE_LIMITED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  try {
    const deadline = Date.now() + 8000;
    while (!existsSync(queuePath) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(existsSync(queuePath), true, output);
    assert.match(output, /auto-rescue queued durably/);
    const queue = readQueue(queuePath);
    assert.equal(queue.length, 1);
    assert.equal(queue[0].state, 'pending');
    assert.ok(queue[0].dueAt);
    assert.equal(existsSync(promptFile), false);
  } finally {
    child.kill();
  }
});

test('daemon dispatches a due durable rescue exactly once', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-daemon-rescue-'));
  const ledgerDir = join(dir, 'ledger');
  const promptFile = join(dir, 'prompt.txt');
  const queuePath = join(ledgerDir, 'queue.json');
  writeQueue(queuePath, [{
    id: 'q-due-test',
    sessionId: 'fake-session',
    text: 'Continue the previous task',
    state: 'pending' as const,
    createdAt: new Date().toISOString(),
    dueAt: new Date(Date.now() + 100).toISOString(),
  }]);
  const port = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_RESCUE_SCAN_MS: '200',
      DEVINPP_CDP_PORT: '19999',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
      DEVINPP_FAKE_PROMPT_FILE: promptFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  try {
    const deadline = Date.now() + 14000;
    while (!readQueue(queuePath).some((q) => q.id === 'q-due-test' && q.state === 'sent') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    const sent = readQueue(queuePath).filter((q) => q.id === 'q-due-test' && q.state === 'sent');
    assert.equal(sent.length, 1, output);
    assert.equal(sent[0].proof?.stopReason, 'end_turn');
    assert.equal((sent[0].proof?.outputTokens ?? 0) > 0, true);
    assert.equal(sent[0].proof?.model, 'swe-2-high');
    assert.equal(sent[0].proof?.speed, 'standard');
    assert.equal(existsSync(promptFile), true, output);
  } finally {
    child.kill();
  }
});

test('in-flight prompts are not falsely cancellable and failure remains truthful', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-queue-cancel-inflight-'));
  const queuePath = join(dir, 'queue.json');
  const promptFile = join(dir, 'prompt.txt');
  const item = addQueueItem(queuePath, 'fake-session', 'Continue the previous task');
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'queue', 'dispatch', 'fake-session', `--queue=${queuePath}`, `--out=${join(dir, 'fake.jsonl')}`, '--yes', `--bin=${join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs')}`], {
    env: { ...process.env, HOME: dir, DEVINPP_FAKE_PROMPT_FILE: promptFile, DEVINPP_FAKE_LIMITED: '1', DEVINPP_FAKE_PROMPT_DELAY_MS: '250' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const deadline = Date.now() + 5000;
  while (!existsSync(promptFile) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(existsSync(promptFile), true, output);
  assert.equal(cancelQueueItems(queuePath, { id: item.id }).length, 0);
  assert.equal(Boolean(readQueue(queuePath).find((q) => q.id === item.id)?.promptStartedAt), true);
  child.kill();
  await new Promise((resolve) => child.on('exit', resolve));
});

test('queue cancellation during middleware prevents dispatch prompt', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-queue-cancel-middleware-'));
  const queuePath = join(dir, 'queue.json');
  const promptFile = join(dir, 'prompt.txt');
  const middlewareDir = join(dir, '.config', 'devinpp', 'middleware');
  mkdirSync(middlewareDir, { recursive: true });
  writeFileSync(join(middlewareDir, 'cancel-hook.mjs'), `import { readFileSync, writeFileSync } from 'node:fs';
export default { async onPrompt() {
  const path = process.env.DEVINPP_TEST_QUEUE_TO_CANCEL;
  const items = JSON.parse(readFileSync(path, 'utf8'));
  for (const q of items) if (q.state === 'pending') { q.state = 'cancelled'; q.cancelledAt = new Date().toISOString(); }
  writeFileSync(path, JSON.stringify(items));
  await new Promise((resolve) => setTimeout(resolve, 20));
} };
`);
  const item = addQueueItem(queuePath, 'fake-session', 'Continue the previous task');
  const child = spawn(process.execPath, [
    join(process.cwd(), 'src/cli.ts'),
    'queue',
    'dispatch',
    'fake-session',
    `--queue=${queuePath}`,
    `--out=${join(dir, 'fake.jsonl')}`,
    '--yes',
    `--bin=${join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs')}`,
  ], {
    env: { ...process.env, HOME: dir, DEVINPP_FAKE_PROMPT_FILE: promptFile, DEVINPP_TEST_QUEUE_TO_CANCEL: queuePath },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const exitCode = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(exitCode, 0, output);
  assert.match(output, /no rescue prompt sent/);
  assert.equal(existsSync(promptFile), false, output);
  assert.equal(readQueue(queuePath).find((q) => q.id === item.id)?.state, 'cancelled');
});

test('interrupt command sends the official session cancel notification', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-interrupt-cli-'));
  enableOfficialDaemon(dir);
  const cancelFile = join(dir, 'cancel.txt');
  const loadFile = join(dir, 'load.txt');
  const res = spawnSync(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'interrupt', 'fake-session', '--yes', `--bin=${join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs')}`], {
    env: { ...process.env, HOME: dir, DEVINPP_FAKE_CANCEL_FILE: cancelFile, DEVINPP_FAKE_LOAD_MARK_FILE: loadFile },
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /interrupt sent/);
  assert.match(res.stdout, /does not refund/);
  assert.equal(readFileSync(cancelFile, 'utf8'), 'fake-session');
  assert.equal(readFileSync(loadFile, 'utf8'), 'fake-session');
});

test('interrupt command refuses non-daemon mode instead of pretending control', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-interrupt-no-daemon-'));
  const cancelFile = join(dir, 'cancel.txt');
  const res = spawnSync(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'interrupt', 'fake-session', '--yes', `--bin=${join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs')}`], {
    env: { ...process.env, HOME: dir, DEVINPP_FAKE_CANCEL_FILE: cancelFile },
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr + res.stdout, /official daemon mode/);
  assert.equal(existsSync(cancelFile), false);
});

test('queue cancel endpoint cancels all pending work without dispatching it', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-queue-cancel-api-'));
  enableOfficialDaemon(dir);
  const ledgerDir = join(dir, 'ledger');
  const promptFile = join(dir, 'prompt.txt');
  const queuePath = join(ledgerDir, 'queue.json');
  mkdirSync(ledgerDir, { recursive: true });
  const dbDir = join(dir, '.local', 'share', 'devin', 'cli');
  mkdirSync(dbDir, { recursive: true });
  const cacheDb = new DatabaseSync(join(dbDir, 'sessions.db'));
  cacheDb.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, model TEXT NOT NULL)');
  cacheDb.prepare('INSERT INTO sessions (id, model) VALUES (?, ?)').run('session-c', 'swe-2-high');
  cacheDb.prepare('INSERT INTO sessions (id, model) VALUES (?, ?)').run('paid-session', 'paid-model');
  cacheDb.close();
  writeQueue(queuePath, [
    { id: 'q-cancel-a', sessionId: 'session-a', text: 'A', state: 'pending', createdAt: new Date().toISOString(), dueAt: new Date(Date.now() + 60_000).toISOString() },
    { id: 'q-cancel-b', sessionId: 'session-b', text: 'B', state: 'pending', createdAt: new Date().toISOString(), dueAt: new Date(Date.now() + 60_000).toISOString() },
  ]);
  const port = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_RESCUE_SCAN_MS: '60000',
      DEVINPP_CONTINUITY_SCAN_MS: '60000',
      DEVINPP_NOTIFY_SCAN_MS: '60000',
      DEVINPP_CDP_PORT: '19999',
      DEVINPP_LOCAL_WRITE_TOKEN: 'test-local-write-token',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
      DEVINPP_FAKE_PROMPT_FILE: promptFile,
      DEVINPP_FAKE_CANCEL_FILE: join(dir, 'cancel-marker.txt'),
      DEVINPP_FAKE_LOAD_MARK_FILE: join(dir, 'load-marker.txt'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  try {
    const deadline = Date.now() + 10_000;
    let up = false;
    while (Date.now() < deadline && !up) {
      try {
        up = (await fetch(`http://127.0.0.1:${port}/api/queue`)).ok;
      } catch {
      }
      if (!up) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(up, true, output);
    const emptyDispatch = await fetch(`http://127.0.0.1:${port}/api/queue/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'missing-session' }),
    });
    assert.equal(emptyDispatch.status, 404);
    const futureDispatch = await fetch(`http://127.0.0.1:${port}/api/queue/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-a' }),
    });
    assert.equal(futureDispatch.status, 409);
    assert.equal(existsSync(join(ledgerDir, 'session-a.dispatch.pid')), false);
    const interrupt = await fetch(`http://127.0.0.1:${port}/api/interrupt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-a', reason: 'test' }),
    });
    assert.equal(interrupt.ok, true, output);
    assert.equal(readFileSync(join(dir, 'cancel-marker.txt'), 'utf8'), 'session-a');
    assert.equal(readFileSync(join(dir, 'load-marker.txt'), 'utf8'), 'session-a');
    assert.match(readFileSync(join(ledgerDir, 'session-a.jsonl'), 'utf8'), /interrupt_sent/);
    const traversal = await fetch(`http://127.0.0.1:${port}/api/interrupt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: '../escape' }),
    });
    assert.equal(traversal.status, 400);
    assert.equal(existsSync(join(ledgerDir, '..', 'escape.jsonl')), false);
    for (const [path, method] of [
      ['/api/session/export?session=../escape', 'GET'],
      ['/api/events?session=../escape', 'GET'],
      ['/api/watch?session=../escape', 'POST'],
      ['/api/unwatch?session=../escape', 'POST'],
    ] as const) {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { method });
      assert.equal(res.status, 400, path);
    }
    for (const path of ['/api/queue', '/api/priority', '/api/queue/dispatch', '/api/bookmarks'] as const) {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: '../escape' }),
      });
      assert.equal(res.status, 400, path);
    }
    const paidPolicy = await fetch(`http://127.0.0.1:${port}/api/policy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ allowedModels: ['swe-2-high-lightning'] }),
    });
    assert.equal(paidPolicy.status, 400);
    const freePolicy = await fetch(`http://127.0.0.1:${port}/api/policy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ allowedModels: ['swe-2-high'] }),
    });
    assert.equal(freePolicy.ok, true);
    assert.equal((await freePolicy.json()).catalogValidated, true);
    const labelPolicy = await fetch(`http://127.0.0.1:${port}/api/policy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ allowedModels: ['SWE-2 High'] }),
    });
    assert.equal(labelPolicy.ok, true);
    assert.deepEqual((await labelPolicy.json()).policy.allowedModels, ['swe-2-high']);
    const usageResponse = await fetch(`http://127.0.0.1:${port}/api/usage`);
    const usageJson = await usageResponse.json();
    assert.equal(usageJson.modelCatalog.entries, 2);
    assert.equal(usageJson.modelCatalog.freeModels, 1);
    const warm = await fetch(`http://127.0.0.1:${port}/api/cache-keepalive`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-c' }),
    });
    assert.equal(warm.ok, true, output);
    assert.equal(readQueue(queuePath).find((q) => q.sessionId === 'session-c')?.reason, 'cache-keepalive');
    assert.equal(readQueue(queuePath).find((q) => q.sessionId === 'session-c')?.text, CACHE_KEEPALIVE_PROMPT);
    const warmAgain = await fetch(`http://127.0.0.1:${port}/api/cache-keepalive`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-c' }),
    });
    assert.equal((await warmAgain.json()).already, true);
    assert.equal(readQueue(queuePath).filter((q) => q.sessionId === 'session-c').length, 1);
    const autoWarm = await fetch(`http://127.0.0.1:${port}/api/cache-keepalive`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-c', auto: true }),
    });
    assert.equal((await autoWarm.json()).auto, true);
    assert.equal(JSON.parse(readFileSync(join(ledgerDir, 'cache-keepalive.json'), 'utf8')).sessions['session-c'].auto, true);
    const paidWarm = await fetch(`http://127.0.0.1:${port}/api/cache-keepalive`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'paid-session' }),
    });
    assert.equal(paidWarm.status, 400);
    assert.equal(readQueue(queuePath).some((q) => q.sessionId === 'paid-session'), false);
    writeFileSync(join(ledgerDir, 'cache-keepalive.json'), JSON.stringify({ sessions: { 'session-c': { auto: true }, 'paid-session': { auto: true } } }));
    const disablePaid = await fetch(`http://127.0.0.1:${port}/api/cache-keepalive`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'paid-session', auto: false }),
    });
    assert.equal(disablePaid.ok, true);
    assert.equal(JSON.parse(readFileSync(join(ledgerDir, 'cache-keepalive.json'), 'utf8')).sessions['paid-session'].auto, false);
    const cancelWarm = await fetch(`http://127.0.0.1:${port}/api/queue/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-c' }),
    });
    assert.equal(cancelWarm.ok, true, output);
    const hostile = await fetch(`http://127.0.0.1:${port}/api/queue/cancel`, {
      method: 'POST',
      headers: { origin: 'https://evil.example' },
      body: JSON.stringify({ all: true }),
    });
    assert.equal(hostile.status, 403);
    assert.equal(readQueue(queuePath).filter((q) => ['session-a', 'session-b'].includes(q.sessionId)).every((q) => q.state === 'pending'), true);
    const desktopWithoutToken = await fetch(`http://127.0.0.1:${port}/api/queue/cancel`, {
      method: 'POST',
      headers: { origin: 'vscode-file://vscode-app', 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-a' }),
    });
    assert.equal(desktopWithoutToken.status, 403);
    assert.equal(readQueue(queuePath).filter((q) => ['session-a', 'session-b'].includes(q.sessionId)).every((q) => q.state === 'pending'), true);
    const preflight = await fetch(`http://127.0.0.1:${port}/api/queue/cancel`, {
      method: 'OPTIONS',
      headers: { origin: 'vscode-file://vscode-app', 'access-control-request-headers': 'content-type,x-devinpp-token', 'access-control-request-method': 'POST' },
    });
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get('access-control-allow-headers') || '', /x-devinpp-token/);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'vscode-file://vscode-app');
    const desktopWithToken = await fetch(`http://127.0.0.1:${port}/api/queue/cancel`, {
      method: 'POST',
      headers: { origin: 'vscode-file://vscode-app', 'content-type': 'application/json', 'x-devinpp-token': 'test-local-write-token' },
      body: JSON.stringify({ sessionId: 'session-a' }),
    });
    assert.equal(desktopWithToken.ok, true, output);
    assert.equal(desktopWithToken.headers.get('access-control-allow-origin'), 'vscode-file://vscode-app');
    assert.equal((await desktopWithToken.json()).cancelled, 1);
    const hostileRead = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { origin: 'https://evil.example' } });
    assert.equal(hostileRead.headers.get('access-control-allow-origin'), null);
    const hostileStream = await fetch(`http://127.0.0.1:${port}/api/events/stream`, { headers: { origin: 'https://evil.example' } });
    assert.equal(hostileStream.headers.get('access-control-allow-origin'), null);
    await hostileStream.body?.cancel();
    const desktopRead = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { origin: 'vscode-file://vscode-app', 'x-devinpp-token': 'test-local-write-token' } });
    assert.equal(desktopRead.headers.get('access-control-allow-origin'), 'vscode-file://vscode-app');
    assert.equal(readQueue(queuePath).find((q) => q.sessionId === 'session-a')?.state, 'cancelled');
    assert.equal(readQueue(queuePath).find((q) => q.sessionId === 'session-b')?.state, 'pending');
    const valid = await fetch(`http://127.0.0.1:${port}/api/queue/cancel`, { method: 'POST', body: JSON.stringify({ all: true }) });
    assert.equal(valid.ok, true, output);
    assert.equal((await valid.json()).cancelled, 1);
    assert.equal(readQueue(queuePath).every((q) => q.state === 'cancelled'), true);
    assert.equal(existsSync(promptFile), false);
  } finally {
    child.kill();
  }
});

test('usage endpoint exposes cloud ACU burn attribution from quota history', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-cloud-usage-api-'));
  const ledgerDir = join(dir, 'ledger');
  mkdirSync(ledgerDir, { recursive: true });
  writeFileSync(join(ledgerDir, 'spike-copy.jsonl'), replayTranscript('fixtures/spike-session.jsonl').map((event) => JSON.stringify(event)).join('\n') + '\n');
  const cliDir = join(dir, '.local', 'share', 'devin', 'cli');
  mkdirSync(cliDir, { recursive: true });
  const passiveDb = new DatabaseSync(join(cliDir, 'sessions.db'));
  passiveDb.exec('CREATE TABLE message_nodes (session_id TEXT, node_id INTEGER, created_at INTEGER, chat_message TEXT, metadata TEXT)');
  passiveDb.prepare('INSERT INTO message_nodes VALUES (?,?,?,?,?)').run(
    'passive-only',
    1,
    Math.floor(Date.now() / 1000),
    JSON.stringify({ message_id: 'passive-one', role: 'assistant', metadata: { finish_reason: 'stop', generation_model: 'swe-2-high-lightning', metrics: { input_tokens: 123, output_tokens: 4, cache_read_tokens: 5 } } }),
    '{}',
  );
  passiveDb.prepare('INSERT INTO message_nodes VALUES (?,?,?,?,?)').run(
    'spike-copy',
    2,
    Math.floor(Date.now() / 1000),
    JSON.stringify({ message_id: 'legacy-without-model', role: 'assistant', metadata: { finish_reason: 'stop', metrics: { input_tokens: 999999, output_tokens: 999, cache_read_tokens: 999 } } }),
    '{}',
  );
  passiveDb.prepare('INSERT INTO message_nodes VALUES (?,?,?,?,?)').run(
    'probe-session',
    3,
    Math.floor(Date.now() / 1000),
    JSON.stringify({ message_id: 'probe-passive-one', role: 'assistant', metadata: { finish_reason: 'stop', generation_model: 'swe-2-high-lightning', metrics: { input_tokens: 50, output_tokens: 3, cache_read_tokens: 7 } } }),
    '{}',
  );
  passiveDb.close();
  const now = Date.now();
  const snapshot = (hoursAgo: number, acu: number, weekly = 50) => JSON.stringify({
    at: new Date(now - hoursAgo * 3600_000).toISOString(),
    quota: { weekly_percentage: weekly, daily_percentage: 10 },
    sessions: [{ uuid: 'cloud-one', title: 'Cloud One', acuUsedIncludingChildren: acu }],
  });
  writeFileSync(join(ledgerDir, 'quota-history.jsonl'), `${snapshot(2, 4, 50)}\n${snapshot(0, 7, 52)}\n`);
  writeFileSync(join(ledgerDir, 'rate-limit-probe.json'), JSON.stringify({ sessionId: 'probe-session' }));
  const port = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_RESCUE_SCAN_MS: '60000',
      DEVINPP_CONTINUITY_SCAN_MS: '60000',
      DEVINPP_NOTIFY_SCAN_MS: '60000',
      DEVINPP_CACHE_KEEPALIVE_SCAN_MS: '60000',
      DEVINPP_MIDDLEWARE_TICK_MS: '60000',
      DEVINPP_CDP_PORT: '19999',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  try {
    const deadline = Date.now() + 10_000;
    let body: any = null;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/usage`);
        if (r.ok) {
          body = await r.json();
          if (body.cloudUsage?.sessions?.length) break;
        }
      } catch {
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(body?.modelUsage?.[0]?.model, 'swe-2-high', output);
    assert.equal(body?.modelUsage?.[0]?.free, true, output);
    assert.equal(body?.modelUsage?.[0]?.input > 0, true, output);
    assert.equal(body?.modelUsage?.some((row: any) => row.model === 'unknown'), false, output);
    const passiveModel = body?.modelUsage?.find((row: any) => row.model === 'swe-2-high-lightning');
    assert.equal(passiveModel?.free, false, output);
    assert.equal(passiveModel?.input, 123, output);
    assert.equal(passiveModel?.cache, 5, output);
    const passive24h = body?.modelUsage24h?.find((row: any) => row.model === 'swe-2-high-lightning');
    assert.equal(passive24h?.input, 123, output);
    assert.equal(body?.modelUsage24h?.some((row: any) => row.model === 'unknown'), false, output);
    const passiveOnlyUsage = body?.sessions?.find((row: any) => row.id === 'passive-only')?.usage24h;
    assert.deepEqual(passiveOnlyUsage, { turns: 1, input: 123, output: 4, cache: 5 }, output);
    const probeUsage = body?.sessions?.find((row: any) => row.id === 'probe-session')?.usage24h;
    assert.deepEqual(probeUsage, { turns: 1, input: 50, output: 3, cache: 7 }, output);
    assert.equal(body?.cloudUsage?.totalDeltaAcu, 3, output);
    assert.equal(body?.cloudUsage?.sessions?.[0]?.uuid, 'cloud-one');
    assert.equal(body?.cloudUsage?.sessions?.[0]?.acuPerHour, 1.5);
    const light = await fetch(`http://127.0.0.1:${port}/api/cloud-usage`);
    const lightBody = await light.json();
    assert.equal(lightBody.totalDeltaAcu, 3);
    assert.equal(lightBody.sessions?.[0]?.uuid, 'cloud-one');
    assert.equal(lightBody.snapshotStale, false);
    assert.equal(lightBody.quotaBurn?.deltaPercentage, 2);
    assert.equal(lightBody.quotaBurn?.percentagePerHour, 1);
    const postSnapshot = async (offsetMs: number, acu: number) => fetch(`http://127.0.0.1:${port}/api/cloud`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        at: new Date(now + offsetMs).toISOString(),
        orgId: 'org-one',
        quota: { weekly_percentage: 50, daily_percentage: 10 },
        sessions: [{ uuid: 'cloud-one', title: 'Cloud One', acuUsedIncludingChildren: acu }],
      }),
    });
    assert.equal((await postSnapshot(30_000, 8)).ok, true);
    assert.equal(readFileSync(join(ledgerDir, 'quota-history.jsonl'), 'utf8').trim().split('\n').length, 3);
    assert.equal((await postSnapshot(121_000, 9)).ok, true);
    const lines = readFileSync(join(ledgerDir, 'quota-history.jsonl'), 'utf8').trim().split('\n');
    assert.equal(lines.length, 4);
    assert.equal(JSON.parse(lines.at(-1)!).sessions[0].acuUsedIncludingChildren, 9);
    appendFileSync(join(ledgerDir, 'quota-history.jsonl'), '{"partial"');
    assert.equal((await postSnapshot(150_000, 10)).ok, true);
    const repairedLines = readFileSync(join(ledgerDir, 'quota-history.jsonl'), 'utf8').trim().split('\n');
    assert.equal(repairedLines.at(-2), '{"partial"');
    assert.equal(JSON.parse(repairedLines.at(-1)!).sessions[0].acuUsedIncludingChildren, 10);
    const historyCount = repairedLines.length;
    const sessionsOnly = await fetch(`http://127.0.0.1:${port}/api/cloud`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ at: new Date(now + 180_000).toISOString(), orgId: 'org-one', sessions: [{ uuid: 'cloud-one', acuUsedIncludingChildren: 11 }] }),
    });
    assert.equal(sessionsOnly.ok, true);
    const merged = await (await fetch(`http://127.0.0.1:${port}/api/cloud`)).json();
    assert.equal(merged.quota?.weekly_percentage, 50);
    assert.equal(merged.quotaAt, new Date(now + 150_000).toISOString());
    assert.equal(merged.sessions[0]?.acuUsedIncludingChildren, 11);
    assert.equal(readFileSync(join(ledgerDir, 'quota-history.jsonl'), 'utf8').trim().split('\n').length, historyCount);
    const foreignOrg = await fetch(`http://127.0.0.1:${port}/api/cloud`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ at: new Date(now + 181_000).toISOString(), orgId: 'org-two', sessions: [] }),
    });
    assert.equal(foreignOrg.ok, true);
    const scoped = await (await fetch(`http://127.0.0.1:${port}/api/cloud`)).json();
    assert.equal(scoped.quota, null);
    assert.deepEqual(scoped.automations, []);
  } finally {
    child.kill();
  }
});

test('steer endpoint sends prompt through cost-guarded ACP and records evidence', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-steer-api-'));
  const ledgerDir = join(dir, 'ledger');
  mkdirSync(ledgerDir, { recursive: true });
  const promptFile = join(dir, 'prompt.txt');
  const port = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_CDP_PORT: '19999',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
      DEVINPP_FAKE_PROMPT_FILE: promptFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  try {
    const deadline = Date.now() + 10000;
    let ok = false;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/steer`, { method: 'POST', body: JSON.stringify({ sessionId: 'fake-session', text: 'steer now' }) });
        if (r.ok) { ok = true; break; }
      } catch {
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(ok, true, output);
    assert.equal(readFileSync(promptFile, 'utf8'), 'steer now');
    const ledger = readFileSync(join(ledgerDir, 'fake-session.jsonl'), 'utf8');
    assert.match(ledger, /steer_sent/);
    assert.match(ledger, /steer now/);
  } finally {
    child.kill();
  }
});

test('unattended permission outcome allows routine work once but rejects high-risk commands', () => {
  const options = [
    { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
    { optionId: 'reject_once', kind: 'reject_once', name: 'Reject once' },
  ];
  const routine = unattendedPermissionOutcome({ options, toolCall: { title: 'Run shell command', input: 'cat > proof.txt' } });
  assert.equal(routine.outcome.outcome, 'selected');
  assert.equal(routine.outcome.optionId, 'allow_once');
  const dangerous = unattendedPermissionOutcome({ options, toolCall: { title: 'Run shell command', input: 'sudo rm -rf /tmp/x' } });
  assert.equal(dangerous.outcome.outcome, 'selected');
  assert.equal(dangerous.outcome.optionId, 'reject_once');
});

test('rescue queue ordering is strict priority then due time', () => {
  const items = [
    { id: 'low', sessionId: 'a', priority: 10, dueAt: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z' },
    { id: 'high', sessionId: 'b', priority: 90, dueAt: '2026-01-01T00:10:00Z', createdAt: '2026-01-01T00:00:00Z' },
    { id: 'mid-earlier', sessionId: 'c', priority: 50, dueAt: '2026-01-01T00:01:00Z', createdAt: '2026-01-01T00:00:00Z' },
    { id: 'mid-later', sessionId: 'd', priority: 50, dueAt: '2026-01-01T00:02:00Z', createdAt: '2026-01-01T00:00:00Z' },
  ];
  assert.deepEqual(sortRescueQueue(items, {}).map((q) => q.id), ['high', 'mid-earlier', 'mid-later', 'low']);
  assert.equal(compareRescueQueueItems(items[0], items[1], {}) > 0, true);
});

test('due auto-rescue dispatches highest priority session first', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-priority-dispatch-'));
  const ledgerDir = join(dir, 'ledger');
  mkdirSync(ledgerDir, { recursive: true });
  const promptFile = join(dir, 'prompt.txt');
  const queuePath = join(ledgerDir, 'queue.json');
  const now = new Date().toISOString();
  writeQueue(queuePath, [
    { id: 'q-low', sessionId: 'low-session', text: 'LOW priority rescue', state: 'pending', createdAt: now, priority: 10 },
    { id: 'q-high', sessionId: 'high-session', text: 'HIGH priority rescue', state: 'pending', createdAt: now, priority: 90 },
  ]);
  const port = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_RESCUE_SCAN_MS: '150',
      DEVINPP_CONTINUITY_SCAN_MS: '60000',
      DEVINPP_CDP_PORT: '19999',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
      DEVINPP_FAKE_PROMPT_FILE: promptFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  try {
    const deadline = Date.now() + 12000;
    while (!readQueue(queuePath).some((q) => q.id === 'q-high' && q.state === 'sent') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    const items = readQueue(queuePath);
    assert.equal(items.find((q) => q.id === 'q-high')?.state, 'sent', output);
    assert.equal(items.find((q) => q.id === 'q-low')?.state, 'pending', output);
    assert.equal(readFileSync(promptFile, 'utf8'), 'HIGH priority rescue');
  } finally {
    child.kill();
  }
});

test('slow probe reselects the highest-priority due rescue before dispatch', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-probe-reselect-'));
  const ledgerDir = join(dir, 'ledger');
  mkdirSync(ledgerDir, { recursive: true });
  const promptFile = join(dir, 'prompt.txt');
  const queuePath = join(ledgerDir, 'queue.json');
  writeQueue(queuePath, [
    { id: 'q-low', sessionId: 'low-session', text: 'LOW priority rescue', state: 'pending', createdAt: new Date().toISOString(), priority: 10 },
  ]);
  const port = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_RESCUE_SCAN_MS: '150',
      DEVINPP_CONTINUITY_SCAN_MS: '60000',
      DEVINPP_NOTIFY_SCAN_MS: '60000',
      DEVINPP_CDP_PORT: '19999',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
      DEVINPP_FAKE_PROMPT_FILE: promptFile,
      DEVINPP_FAKE_PROMPT_DELAY_MS: '900',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  try {
    const lockPath = join(ledgerDir, 'rate-limit-probe-lock.sqlite');
    const probeDeadline = Date.now() + 8000;
    while (!existsSync(lockPath) && Date.now() < probeDeadline) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(existsSync(lockPath), true, output);
    writeQueue(queuePath, [
      ...readQueue(queuePath),
      { id: 'q-high', sessionId: 'high-session', text: 'HIGH priority rescue', state: 'pending', createdAt: new Date().toISOString(), priority: 90 },
    ]);
    const deadline = Date.now() + 12000;
    while (!readQueue(queuePath).some((q) => q.id === 'q-high' && q.state === 'sent') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    const items = readQueue(queuePath);
    assert.equal(items.find((q) => q.id === 'q-high')?.state, 'sent', output);
    assert.equal(items.find((q) => q.id === 'q-low')?.state, 'pending', output);
  } finally {
    child.kill();
  }
});

test('manual rescue serialization survives an in-flight probe', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-probe-manual-overlap-'));
  const ledgerDir = join(dir, 'ledger');
  mkdirSync(ledgerDir, { recursive: true });
  const queuePath = join(ledgerDir, 'queue.json');
  writeQueue(queuePath, [
    { id: 'q-low', sessionId: 'low-session', text: 'LOW priority rescue', state: 'pending', createdAt: new Date().toISOString(), priority: 10 },
  ]);
  const port = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_RESCUE_SCAN_MS: '150',
      DEVINPP_CONTINUITY_SCAN_MS: '60000',
      DEVINPP_NOTIFY_SCAN_MS: '60000',
      DEVINPP_CDP_PORT: '19999',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
      DEVINPP_FAKE_PROMPT_FILE: join(dir, 'prompt.txt'),
      DEVINPP_FAKE_PROMPT_DELAY_MS: '900',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  try {
    const lockPath = join(ledgerDir, 'rate-limit-probe-lock.sqlite');
    const probeDeadline = Date.now() + 8000;
    while (!existsSync(lockPath) && Date.now() < probeDeadline) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(existsSync(lockPath), true, output);
    writeQueue(queuePath, [
      ...readQueue(queuePath),
      { id: 'q-high', sessionId: 'high-session', text: 'HIGH priority rescue', state: 'pending', createdAt: new Date().toISOString(), priority: 90 },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 700));
    const manual = await fetch(`http://127.0.0.1:${port}/api/queue/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'low-session' }),
    });
    assert.equal(manual.ok, true, output);
    const highPidPath = join(ledgerDir, 'high-session.dispatch.pid');
    const deadline = Date.now() + 9000;
    while (Date.now() < deadline) {
      const lowState = readQueue(queuePath).find((q) => q.id === 'q-low')?.state;
      if (lowState === 'sent') break;
      assert.equal(existsSync(highPidPath), false, output);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(readQueue(queuePath).find((q) => q.id === 'q-low')?.state, 'sent', output);
    const highDeadline = Date.now() + 9000;
    while (!readQueue(queuePath).some((q) => q.id === 'q-high' && q.state === 'sent') && Date.now() < highDeadline) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(readQueue(queuePath).find((q) => q.id === 'q-high')?.state, 'sent', output);
  } finally {
    child.kill();
  }
});

test('auto continuity watches and queues an unfinished free-model session without manual action', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-auto-continuity-'));
  const ledgerDir = join(dir, 'ledger');
  const dbDir = join(dir, '.local', 'share', 'devin', 'cli');
  mkdirSync(dbDir, { recursive: true });
  mkdirSync(ledgerDir, { recursive: true });
  const nowSec = Math.floor(Date.now() / 1000);
  const db = new DatabaseSync(join(dbDir, 'sessions.db'));
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, working_directory TEXT NOT NULL, backend_type TEXT NOT NULL, model TEXT NOT NULL, agent_mode TEXT NOT NULL, created_at INTEGER NOT NULL, last_activity_at INTEGER NOT NULL, title TEXT, main_chain_id INTEGER, shell_last_seen_index INTEGER DEFAULT 0, cogs_json TEXT, workspace_dirs TEXT, hidden INTEGER NOT NULL DEFAULT 0, metadata TEXT);
CREATE TABLE message_nodes (session_id TEXT, node_id INTEGER, created_at INTEGER, chat_message TEXT, metadata TEXT);`);
  db.prepare('INSERT INTO sessions (id, working_directory, backend_type, model, agent_mode, created_at, last_activity_at, title, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)')
    .run('auto-session', dir, 'windsurf', 'swe-2-high', 'ask', nowSec - 600, nowSec - 300, 'auto continuity test');
  db.prepare('INSERT INTO message_nodes (session_id, node_id, created_at, chat_message, metadata) VALUES (?, ?, ?, ?, ?)')
    .run('auto-session', 1, nowSec - 300, JSON.stringify({ message_id: 'u1', role: 'user', content: 'continue' }), '{}');
  db.close();
  const promptFile = join(dir, 'prompt.txt');
  const port = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_RESCUE_SCAN_MS: '150',
      DEVINPP_CONTINUITY_SCAN_MS: '200',
      DEVINPP_NOTIFY_SCAN_MS: '60000',
      DEVINPP_CDP_PORT: '19999',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
      DEVINPP_FAKE_PROMPT_FILE: promptFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  try {
    const queuePath = join(ledgerDir, 'queue.json');
    const deadline = Date.now() + 14000;
    while (!readQueue(queuePath).some((q) => q.sessionId === 'auto-session' && q.state === 'sent') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    const item = readQueue(queuePath).find((q) => q.sessionId === 'auto-session');
    assert.equal(item?.state, 'sent', output);
    assert.equal(item?.reason, 'auto-unfinished');
    assert.equal(item?.priority, 50);
    assert.match(readFileSync(promptFile, 'utf8'), /Continue the previous task/);
    assert.equal(existsSync(join(ledgerDir, 'auto-session.watch.pid')) || output.includes('auto-watch armed for auto-session'), true, output);
  } finally {
    child.kill();
    killPidFile(join(ledgerDir, 'auto-session.watch.pid'));
  }
});

test('auto continuity never watches a session locked by another process', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-auto-watch-lock-'));
  const ledgerDir = join(dir, 'ledger');
  const dbDir = join(dir, '.local', 'share', 'devin', 'cli');
  const lockDir = join(dbDir, 'session_locks');
  mkdirSync(dbDir, { recursive: true });
  mkdirSync(ledgerDir, { recursive: true });
  mkdirSync(lockDir, { recursive: true });
  mkdirSync(join(dir, '.config', 'devinpp'), { recursive: true });
  writeFileSync(join(dir, '.config', 'devinpp', 'config.json'), JSON.stringify({ features: { autoWatch: true, autoResume: false, probeBeforeRescue: false } }));
  const nowSec = Math.floor(Date.now() / 1000);
  const db = new DatabaseSync(join(dbDir, 'sessions.db'));
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, working_directory TEXT NOT NULL, backend_type TEXT NOT NULL, model TEXT NOT NULL, agent_mode TEXT NOT NULL, created_at INTEGER NOT NULL, last_activity_at INTEGER NOT NULL, title TEXT, main_chain_id INTEGER, shell_last_seen_index INTEGER DEFAULT 0, cogs_json TEXT, workspace_dirs TEXT, hidden INTEGER NOT NULL DEFAULT 0, metadata TEXT);
CREATE TABLE message_nodes (session_id TEXT, node_id INTEGER, created_at INTEGER, chat_message TEXT, metadata TEXT);`);
  db.prepare('INSERT INTO sessions (id, working_directory, backend_type, model, agent_mode, created_at, last_activity_at, title, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)')
    .run('locked-session', dir, 'windsurf', 'swe-2-high', 'ask', nowSec - 300, nowSec - 200, 'user-held session');
  db.prepare('INSERT INTO message_nodes (session_id, node_id, created_at, chat_message, metadata) VALUES (?, ?, ?, ?, ?)')
    .run('locked-session', 1, nowSec - 200, JSON.stringify({ message_id: 'u1', role: 'user', content: 'continue' }), '{}');
  db.prepare('INSERT INTO sessions (id, working_directory, backend_type, model, agent_mode, created_at, last_activity_at, title, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)')
    .run('free-session', dir, 'windsurf', 'swe-2-high', 'ask', nowSec - 700, nowSec - 500, 'unattended session');
  db.prepare('INSERT INTO message_nodes (session_id, node_id, created_at, chat_message, metadata) VALUES (?, ?, ?, ?, ?)')
    .run('free-session', 1, nowSec - 500, JSON.stringify({ message_id: 'u2', role: 'user', content: 'continue' }), '{}');
  db.close();
  // A live process whose command line contains 'devin' and 'acp' stands in for
  // Devin Desktop holding the ACP session lock.
  const holderPath = join(dir, 'devin-acp-lock-holder.mjs');
  writeFileSync(holderPath, 'setInterval(() => {}, 1000);\n');
  const holder = spawn(process.execPath, [holderPath], { stdio: 'ignore' });
  writeFileSync(join(lockDir, 'locked-session.lock'), String(holder.pid));
  const port = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_CONTINUITY_SCAN_MS: '2000',
      DEVINPP_RESCUE_SCAN_MS: '60000',
      DEVINPP_NOTIFY_SCAN_MS: '60000',
      DEVINPP_CDP_PORT: '19999',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  try {
    const deadline = Date.now() + 12000;
    while (!output.includes('auto-watch armed for free-session') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(output.includes('auto-watch armed for free-session'), true, output);
    // locked-session is the fresher candidate; a few scan periods must pass
    // without it ever being armed.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    assert.equal(output.includes('auto-watch armed for locked-session'), false, output);
    assert.equal(existsSync(join(ledgerDir, 'locked-session.watch.pid')), false, output);
  } finally {
    child.kill();
    holder.kill();
    killPidFile(join(ledgerDir, 'free-session.watch.pid'));
    killPidFile(join(ledgerDir, 'locked-session.watch.pid'));
  }
});

test('experimental cache keepalive queues and dispatches only for watched idle sessions', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-cache-keepalive-'));
  const ledgerDir = join(dir, 'ledger');
  const dbDir = join(dir, '.local', 'share', 'devin', 'cli');
  mkdirSync(dbDir, { recursive: true });
  mkdirSync(ledgerDir, { recursive: true });
  mkdirSync(join(dir, '.config', 'devinpp'), { recursive: true });
  writeFileSync(join(dir, '.config', 'devinpp', 'config.json'), JSON.stringify({ features: { cacheKeepalive: true, probeBeforeRescue: false } }));
  writeFileSync(join(ledgerDir, 'cache-keepalive.json'), JSON.stringify({ sessions: { 'cache-session': { auto: true } } }));
  const nowSec = Math.floor(Date.now() / 1000);
  const db = new DatabaseSync(join(dbDir, 'sessions.db'));
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, working_directory TEXT NOT NULL, backend_type TEXT NOT NULL, model TEXT NOT NULL, agent_mode TEXT NOT NULL, created_at INTEGER NOT NULL, last_activity_at INTEGER NOT NULL, title TEXT, main_chain_id INTEGER, shell_last_seen_index INTEGER DEFAULT 0, cogs_json TEXT, workspace_dirs TEXT, hidden INTEGER NOT NULL DEFAULT 0, metadata TEXT);
CREATE TABLE message_nodes (session_id TEXT, node_id INTEGER, created_at INTEGER, chat_message TEXT, metadata TEXT);`);
  db.prepare('INSERT INTO sessions (id, working_directory, backend_type, model, agent_mode, created_at, last_activity_at, title, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)')
    .run('cache-session', dir, 'windsurf', 'swe-2-high', 'ask', nowSec - 600, nowSec - 320, 'cache keeper test');
  db.prepare('INSERT INTO message_nodes (session_id, node_id, created_at, chat_message, metadata) VALUES (?, ?, ?, ?, ?)')
    .run('cache-session', 1, nowSec - 320, JSON.stringify({ message_id: 'a1', role: 'assistant', content: 'done', metadata: { metrics: { input_tokens: 12000, output_tokens: 20 } } }), JSON.stringify({ num_tokens_preceding: 12000, is_system_prefix: null }));
  db.close();
  const promptFile = join(dir, 'prompt.txt');
  const port = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_RESCUE_SCAN_MS: '150',
      DEVINPP_CONTINUITY_SCAN_MS: '60000',
      DEVINPP_NOTIFY_SCAN_MS: '60000',
      DEVINPP_CACHE_KEEPALIVE_SCAN_MS: '200',
      DEVINPP_CDP_PORT: '19999',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
      DEVINPP_FAKE_PROMPT_FILE: promptFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  try {
    const deadlineUp = Date.now() + 10_000;
    let up = false;
    while (Date.now() < deadlineUp && !up) {
      try { up = (await fetch(`http://127.0.0.1:${port}/api/queue`)).ok; } catch {}
      if (!up) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(up, true, output);
    const watch = await fetch(`http://127.0.0.1:${port}/api/watch?session=cache-session`, { method: 'POST' });
    assert.equal(watch.ok, true, output);
    const queuePath = join(ledgerDir, 'queue.json');
    const deadline = Date.now() + 12_000;
    while (!readQueue(queuePath).some((q) => q.sessionId === 'cache-session' && q.reason === 'cache-keepalive' && q.state === 'sent') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    const item = readQueue(queuePath).find((q) => q.sessionId === 'cache-session' && q.reason === 'cache-keepalive');
    assert.equal(item?.state, 'sent', output);
    assert.equal(JSON.parse(readFileSync(join(ledgerDir, 'cache-keepalive.json'), 'utf8')).sessions['cache-session'].auto, true);
    assert.equal(item?.priority, 5);
    assert.equal(readFileSync(promptFile, 'utf8'), CACHE_KEEPALIVE_PROMPT);
  } finally {
    child.kill();
    killPidFile(join(ledgerDir, 'cache-session.watch.pid'));
    killPidFile(join(ledgerDir, 'cache-session.dispatch.pid'));
  }
});

test('probeBeforeRescue can disable probing without disabling dispatch', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-probe-disabled-'));
  const ledgerDir = join(dir, 'ledger');
  const queuePath = join(ledgerDir, 'queue.json');
  mkdirSync(join(dir, '.config', 'devinpp'), { recursive: true });
  writeFileSync(join(dir, '.config', 'devinpp', 'config.json'), JSON.stringify({ features: { probeBeforeRescue: false } }));
  writeQueue(queuePath, [{
    id: 'q-probe-disabled',
    sessionId: 'fake-session',
    text: 'Continue the previous task',
    state: 'pending' as const,
    createdAt: new Date().toISOString(),
    dueAt: new Date(Date.now() + 100).toISOString(),
  }]);
  const port = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_RESCUE_SCAN_MS: '200',
      DEVINPP_CDP_PORT: '19999',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  try {
    const deadline = Date.now() + 10000;
    while (!readQueue(queuePath).some((q) => q.id === 'q-probe-disabled' && q.state === 'sent') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(readQueue(queuePath).some((q) => q.id === 'q-probe-disabled' && q.state === 'sent'), true, output);
    assert.equal(existsSync(join(ledgerDir, 'rate-limit-probe.json')), false);
  } finally {
    child.kill();
  }
});

test('context guard sends official compact command at safe threshold', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-context-guard-'));
  const promptFile = join(dir, 'prompt.txt');
  const out = join(dir, 'ledger.jsonl');
  const child = spawn(process.execPath, [
    join(process.cwd(), 'src/cli.ts'),
    'watch',
    'fake-context-session',
    `--bin=${join(process.cwd(), 'fixtures', 'fake-acp-context.mjs')}`,
    `--out=${out}`,
  ], { env: { ...process.env, HOME: dir, DEVINPP_FAKE_PROMPT_FILE: promptFile }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  try {
    const deadline = Date.now() + 10000;
    while (!existsSync(promptFile) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(existsSync(promptFile), true, output);
    assert.equal(readFileSync(promptFile, 'utf8'), '/compact');
    while (!output.includes('context-guard: compact completed: status=completed stop=end_turn') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.match(output, /context-guard: auto-compact at 72\.0% context/);
    assert.match(output, /context-guard: compact completed: status=completed stop=end_turn/);
  } finally {
    child.kill();
  }
});

test('usage aggregation ignores shutdown lifecycle stops as model turns', () => {
  const usage = aggregateUsageEvents([
    { type: 'agent_stopped', at: '2026-01-01T00:00:00.000Z', method: '_cognition.ai/agent_stopped', data: { cause: 'shutdown', stats: { requestId: 'r-shutdown', modelLabel: 'SWE-2 High' } } },
  ]);
  assert.equal(usage.turns, 0);
  assert.equal(usage.input, 0);
  assert.equal(usage.output, 0);
});

test('local session state flags repeated low-cache turns as cost risk with traceable ratio', () => {
  const risk = assessLocalSession({ lastRole: 'assistant', lastNodeAt: 100, nowSec: 1000, watching: false, lockAlive: false, model: 'swe-2-high', modelFree: true, tokens: 1000, stoppedTurns: 2, inputTokens: 10000, cacheReadTokens: 1000 });
  assert.equal(risk.status, 'at_risk');
  assert.equal(risk.label, '低效风险');
  assert.deepEqual(risk.risks, ['cache 命中率 9% 低于 20%']);
  const enoughCache = assessLocalSession({ lastRole: 'assistant', lastNodeAt: 100, nowSec: 1000, watching: false, lockAlive: false, model: 'swe-2-high', modelFree: true, tokens: 1000, stoppedTurns: 2, inputTokens: 10000, cacheReadTokens: 3000 });
  assert.equal(enoughCache.status, 'idle');
});


test('state endpoint survives a hanging ACP session list', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-hanging-list-'));
  const ledgerDir = join(dir, 'ledger');
  mkdirSync(ledgerDir, { recursive: true });
  const ledgerPath = join(ledgerDir, 'demo.jsonl');
  const eventLine = (method: string) => JSON.stringify({ type: 'notification', at: new Date().toISOString(), method, data: {} }) + '\n';
  const stopLine = (requestId: string) => JSON.stringify({ type: 'agent_stopped', at: new Date().toISOString(), sessionId: 'demo', data: { cause: 'complete', stats: { requestId, inputTokens: 1, outputTokens: 2 } } }) + '\n';
  writeFileSync(ledgerPath, eventLine('one') + stopLine('r1'));
  const port = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_RESCUE_SCAN_MS: '60000',
      DEVINPP_CONTINUITY_SCAN_MS: '60000',
      DEVINPP_NOTIFY_SCAN_MS: '60000',
      DEVINPP_CDP_PORT: '19999',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
      DEVINPP_FAKE_HANG_LIST: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  try {
    const started = Date.now();
    const deadline = started + 12_000;
    let body = null;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/state`, { signal: AbortSignal.timeout(7000) });
        if (r.ok) {
          body = await r.json();
          if (/session\/list timed out/.test(String(body.liveError ?? ''))) break;
        }
      } catch {
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(body, output);
    assert.ok(Date.now() - started < 8000, output);
    assert.match(String(body.liveError ?? ''), /session\/list timed out/);
    assert.equal(body.sessions?.find((session: any) => session.id === 'demo')?.events, 2);
    const usageBefore = await (await fetch(`http://127.0.0.1:${port}/api/usage`)).json();
    assert.equal(usageBefore.sessions?.find((session: any) => session.id === 'demo')?.turns, 1);
    appendFileSync(ledgerPath, eventLine('two') + stopLine('r2'));
    let refreshedBody: any = null;
    for (let index = 0; index < 80; index++) {
      refreshedBody = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
      if (refreshedBody.sessions?.find((session: any) => session.id === 'demo')?.events === 4) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(refreshedBody.sessions?.find((session: any) => session.id === 'demo')?.events, 4);
    const usageAfter = await (await fetch(`http://127.0.0.1:${port}/api/usage`)).json();
    assert.equal(usageAfter.sessions?.find((session: any) => session.id === 'demo')?.turns, 2);
  } finally {
    child.kill();
  }
});


test('json model catalog parser preserves metadata and fails closed on cost tier', () => {
  const entries = parseModelCatalogJson(JSON.stringify({
    families: [{
      family_label: 'SWE',
      variants: [
        { model_uid: 'free-model', label: 'Free Model', max_context_tokens: 262000, max_output_tokens: 64000, cost_tier: ' Free ', cost_summary: 'Free within limits', is_new: true, is_beta: false },
        { model_uid: 'paid-model', label: 'Paid Model', max_context_tokens: 1000000, max_output_tokens: 128000, cost_tier: 'standard', cost_summary: '$2 / 1M input', is_new: false, is_beta: true },
        { model_uid: 'unknown-cost-model', label: 'Unknown Cost Model', max_context_tokens: 1000 },
      ],
    }],
  }));
  assert.equal(entries.length, 3);
  assert.equal(entries[0].free, true);
  assert.equal(entries[0].familyLabel, 'SWE');
  assert.equal(entries[0].contextTokens, 262000);
  assert.equal(entries[0].maxOutputTokens, 64000);
  assert.equal(entries[0].costTier, ' Free ');
  assert.equal(entries[0].costSummary, 'Free within limits');
  assert.equal(entries[0].isNew, true);
  assert.equal(entries[0].isBeta, false);
  assert.equal(entries[1].free, false);
  assert.equal(entries[1].isBeta, true);
  assert.equal(entries[2].free, false);
  assert.equal(entries[2].costTier, null);
  assert.equal(entries[2].maxOutputTokens, null);
  assert.deepEqual(parseModelCatalogJson('{not json'), []);
  assert.deepEqual(parseModelCatalogJson('{"families":{}}'), []);
});

test('installed plugin id parser covers bullet and CLI 3000.17 tabular output', () => {
  assert.deepEqual([...parseInstalledPluginIds('• alpha-plugin v1\n• beta-plugin some description\n')].sort(), ['alpha-plugin', 'beta-plugin']);
  const tabular = `Plugins  3 installed

  default  unversioned  built in
  devin-pstack  v1.6.0  workflow skills
  example-plugin  v0.1.0  example
`;
  assert.deepEqual([...parseInstalledPluginIds(tabular)].sort(), ['default', 'devin-pstack', 'example-plugin']);
  assert.equal(parseInstalledPluginIds('No plugins installed\n').size, 0);
  assert.equal(parseInstalledPluginIds('None\n').size, 0);
  assert.equal(parseInstalledPluginIds('Plugins  0 installed\n\n  ---\n').size, 0);
});

test('local sessions include optional working directory and agent mode when present', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-local-optional-columns-'));
  const dbPath = join(dir, 'sessions.db');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, model TEXT, created_at INTEGER, last_activity_at INTEGER, hidden INTEGER, working_directory TEXT, agent_mode TEXT)');
  db.exec('CREATE TABLE message_nodes (session_id TEXT, node_id INTEGER, created_at INTEGER, chat_message TEXT, metadata TEXT)');
  db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?)').run('s', 'Session', 'swe-2-high', 100, 100, 0, '/repo', 'ask');
  db.prepare('INSERT INTO message_nodes VALUES (?,?,?,?,?)').run('s', 1, 100, JSON.stringify({ message_id: 'm1', role: 'assistant' }), JSON.stringify({ num_tokens_preceding: 100 }));
  db.close();
  const row = readLocalSessions(dbPath)[0];
  assert.equal(row.working_directory, '/repo');
  assert.equal(row.agent_mode, 'ask');
  assert.equal(row.tokens, 100);
});

test('passive metrics reuse idle sessions but refresh recently active in-place updates', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-passive-cache-'));
  const dbPath = join(dir, 'sessions.db');
  const nowSec = Math.floor(Date.now() / 1000);
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, last_activity_at INTEGER)');
  db.exec('CREATE TABLE message_nodes (session_id TEXT, node_id INTEGER, created_at INTEGER, chat_message TEXT, metadata TEXT)');
  db.prepare('INSERT INTO sessions VALUES (?,?)').run('idle', nowSec - 1000);
  db.prepare('INSERT INTO sessions VALUES (?,?)').run('active', nowSec);
  const message = (sessionId: string, inputTokens: number, padding = '') => JSON.stringify({ message_id: `${sessionId}-1`, role: 'assistant', content: padding, metadata: { metrics: { input_tokens: inputTokens, output_tokens: 5, cache_read_tokens: 0 } } });
  const insert = db.prepare('INSERT INTO message_nodes VALUES (?,?,?,?,?)');
  insert.run('idle', 1, nowSec - 900, message('idle', 100), '{}');
  insert.run('active', 1, nowSec - 10, message('active', 100), '{}');
  db.close();
  const first = readPassiveMetrics(dbPath);
  assert.equal(first.get('idle')?.inputTokens, 100);
  assert.equal(first.get('active')?.inputTokens, 100);
  const writer = new DatabaseSync(dbPath);
  writer.prepare('UPDATE message_nodes SET chat_message = ? WHERE session_id = ? AND node_id = ?').run(message('active', 300, 'padding that changes the row length'), 'active', 1);
  writer.close();
  const second = readPassiveMetrics(dbPath);
  assert.equal(second.get('idle')?.inputTokens, 100);
  assert.equal(second.get('active')?.inputTokens, 300);
});

test('hud payload installs no paste interceptor so composer paste stays fully native', () => {
  // regression pin for the paste-destruction incidents: the capture-phase paste
  // interceptor proved fragile by design (preventDefault + synthetic redispatch
  // depends on editor internals) and broke real-world paste. the payload must
  // never install a document paste listener again.
  const handlers: any[] = [];
  const fakeDocument = {
    addEventListener: (type: string, handler: any) => { if (type === 'paste') handlers.push(handler); },
    getElementById: () => null,
    querySelectorAll: () => [],
    querySelector: () => null,
    createElement: () => ({ style: {}, appendChild: () => {}, setAttribute: () => {} }),
    createElementNS: () => ({ style: {}, appendChild: () => {}, setAttribute: () => {} }),
    body: null,
  };
  try {
    new Function('window', 'document', buildExpression({ features: { pasteFix: true }, locals: [], sessions: [], queue: [], dispatching: [] }))({} as any, fakeDocument);
  } catch {
  }
  assert.equal(handlers.length, 0, 'no paste listener even when the legacy flag is enabled');
  assert.equal(HUD_PAYLOAD.includes('__devinppPasteFixInstalled'), false);
});


test('menubar script resolves its action helper without a hardcoded user path', () => {
  const source = readFileSync(join(process.cwd(), 'scripts', 'devinpp-menubar.1m.sh'), 'utf8');
  assert.equal(source.includes('/Users/devin/'), false);
  assert.match(source, /SCRIPT_PATH="\$0"/);
  assert.match(source, /realpathSync\(process\.env\.SCRIPT_PATH/);
});


test('live hook mapper covers all official lifecycle events', () => {
  assert.deepEqual(mapHookEventToState({ hook_event_name: 'SessionStart' }), { state: 'starting', event: 'SessionStart', toolName: null, toolSummary: null });
  assert.deepEqual(mapHookEventToState({ hook_event_name: 'UserPromptSubmit' }), { state: 'working', event: 'UserPromptSubmit', toolName: null, toolSummary: null });
  const question = mapHookEventToState({
    hook_event_name: 'PreToolUse',
    tool_name: 'ask_user_question',
    tool_input: { questions: [{ question: '  Which\noption   should I use?  ' }] },
  });
  assert.equal(question?.state, 'waiting_question');
  assert.equal(question?.toolSummary, 'Which option should I use?');
  const edit = mapHookEventToState({ hook_event_name: 'PreToolUse', tool_name: 'edit', tool_input: { file_path: '/tmp/project/file.ts' } });
  assert.equal(edit?.state, 'working');
  assert.equal(edit?.toolSummary, 'file.ts');
  const post = mapHookEventToState({ hook_event_name: 'PostToolUse', tool_name: 'exec' });
  assert.equal(post?.state, 'working');
  assert.equal(post?.toolName, 'exec');
  assert.equal(post?.toolSummary, null);
  const permission = mapHookEventToState({
    hook_event_name: 'PermissionRequest',
    tool_name: 'exec',
    tool_input: { command: 'curl key=secret token=t password=p' },
  });
  assert.equal(permission?.state, 'waiting_permission');
  assert.match(permission?.toolSummary ?? '', /key=\[redacted\]/);
  assert.equal((permission?.toolSummary ?? '').includes('secret'), false);
  const bearer = mapHookEventToState({
    hook_event_name: 'PermissionRequest',
    tool_name: 'exec',
    tool_input: { command: 'curl -H "Authorization: Bearer abc.def"' },
  });
  assert.match(bearer?.toolSummary ?? '', /Bearer \[redacted\]/);
  assert.equal((bearer?.toolSummary ?? '').includes('abc.def'), false);
  assert.deepEqual(mapHookEventToState({ hook_event_name: 'PreCompact', context_pct: 87 }), { state: 'working', event: 'PreCompact', toolName: 'compact', toolSummary: '87% context' });
  assert.deepEqual(mapHookEventToState({ hook_event_name: 'PreCompact' }), { state: 'working', event: 'PreCompact', toolName: 'compact', toolSummary: 'compacting' });
  assert.deepEqual(mapHookEventToState({ hook_event_name: 'Stop' }), { state: 'waiting_input', event: 'Stop', toolName: null, toolSummary: null });
  assert.deepEqual(mapHookEventToState({ hook_event_name: 'PostCompaction' }), { state: 'working', event: 'PostCompaction', toolName: null, toolSummary: null });
  assert.deepEqual(mapHookEventToState({ hook_event_name: 'SessionEnd' }), { state: 'ended', event: 'SessionEnd', toolName: null, toolSummary: null });
  assert.equal(mapHookEventToState({ hook_event_name: 'NotAHook' }), null);
  assert.equal(mapHookEventToState({}), null);
});

test('live hook secret redaction matches the standalone hook runner', () => {
  const command = 'api_key=sk_live_123 github_token=ghp_def --token ghp_abc -H "x-api-key: sec_999"';
  const payload = {
    session_id: 'redaction-parity',
    hook_event_name: 'PreToolUse',
    tool_name: 'exec',
    tool_input: { command },
  };
  const direct = mapHookEventToState(payload);
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-hook-redaction-'));
  const result = spawnSync(process.execPath, [join(process.cwd(), 'scripts', 'devinpp-hook.mjs')], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, DEVINPP_LIVE_STATUS_DIR: dir, DEVINPP_CAPSULES_DIR: join(dir, 'capsules'), DEVINPP_CONFIG_PATH: join(dir, 'config.json'), DEVINPP_SHIELD_AUDIT_PATH: join(dir, 'shield-audit.jsonl') },
  });
  assert.equal(result.status, 0, result.stderr);
  const runnerStatus = JSON.parse(readFileSync(join(dir, 'redaction-parity.json'), 'utf8'));
  assert.equal(runnerStatus.toolSummary, direct?.toolSummary);
  const summary = direct?.toolSummary ?? '';
  assert.match(summary, /api_key=\[redacted\]/);
  assert.match(summary, /github_token=\[redacted\]/);
  assert.match(summary, /--token \[redacted\]/);
  assert.match(summary, /x-api-key: \[redacted\]/);
  for (const secret of ['sk_live_123', 'ghp_def', 'ghp_abc', 'sec_999']) assert.equal(summary.includes(secret), false, secret);

  const credentialShapes = [
    `ghp_${'a'.repeat(10)} sk-ant-${'b'.repeat(8)} -----BEGIN PRIVATE KEY-----\nabc`,
    '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----',
  ];
  for (const [index, shapeCommand] of credentialShapes.entries()) {
    const shapePayload = {
      session_id: `redaction-shape-${index}`,
      hook_event_name: 'PreToolUse',
      tool_name: 'exec',
      tool_input: { command: shapeCommand },
    };
    const shapeDirect = mapHookEventToState(shapePayload);
    const shapeResult = spawnSync(process.execPath, [join(process.cwd(), 'scripts', 'devinpp-hook.mjs')], {
      input: JSON.stringify(shapePayload),
      encoding: 'utf8',
      env: { ...process.env, DEVINPP_LIVE_STATUS_DIR: dir, DEVINPP_CAPSULES_DIR: join(dir, 'capsules'), DEVINPP_CONFIG_PATH: join(dir, 'config.json'), DEVINPP_SHIELD_AUDIT_PATH: join(dir, 'shield-audit.jsonl') },
    });
    assert.equal(shapeResult.status, 0, shapeResult.stderr);
    const shapeRunnerStatus = JSON.parse(readFileSync(join(dir, `redaction-shape-${index}.json`), 'utf8'));
    assert.equal(shapeRunnerStatus.toolSummary, shapeDirect?.toolSummary);
    assert.equal((shapeRunnerStatus.toolSummary ?? '').includes('ghp_'), false);
    assert.equal((shapeRunnerStatus.toolSummary ?? '').includes('sk-ant-'), false);
    assert.equal((shapeRunnerStatus.toolSummary ?? '').includes('PRIVATE KEY'), false);
    assert.match(shapeRunnerStatus.toolSummary ?? '', /redacted-private-key/);
  }
  rmSync(dir, { recursive: true, force: true });
});

test('live hook records support lifecycle, expiry, compaction logs, and invalid ids', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-live-hooks-'));
  const compactionLogPath = join(dir, 'compactions.jsonl');
  const payload = { session_id: 'hook-session', hook_event_name: 'UserPromptSubmit', prompt_id: 'p-1' };
  const livePid = process.pid;
  const status = recordHookPayload(payload, { dir, nowMs: 100_000, pid: livePid, projectDir: '/tmp/project' });
  assert.equal(status?.state, 'working');
  assert.equal(existsSync(join(dir, 'hook-session.json')), true);
  const read = readLiveHookStatuses({ dir, nowSec: 110, isPidAlive: () => true }).get('hook-session');
  assert.equal(read?.state, 'working');
  assert.equal(read?.rawState, 'working');
  assert.equal(read?.promptId, 'p-1');
  assert.equal(read?.projectDir, '/tmp/project');
  assert.equal(read?.ageSec, 10);

  const stale = readLiveHookStatuses({ dir, nowSec: 100 + 601, isPidAlive: () => true }).get('hook-session');
  assert.equal(stale?.state, 'stale');
  assert.equal(stale?.rawState, 'working');
  assert.equal(stale?.stale, true);
  assert.equal(readLiveHookStatuses({ dir, nowSec: 100 + 7201, isPidAlive: () => true }).has('hook-session'), false);
  assert.equal(readLiveHookStatuses({ dir, nowSec: 110, isPidAlive: () => false }).has('hook-session'), false);

  assert.equal(recordHookPayload({ session_id: '../bad', hook_event_name: 'UserPromptSubmit' }, { dir }), null);
  assert.equal(existsSync(join(dir, 'bad.json')), false);
  assert.equal(existsSync(compactionLogPath), false);
  const compacted = recordHookPayload({ session_id: 'compact-session', hook_event_name: 'PostCompaction', official: true }, { dir, compactionLogPath });
  assert.equal(compacted?.state, 'working');
  assert.match(readFileSync(compactionLogPath, 'utf8'), /compact-session/);

  recordHookPayload({ session_id: 'ended-session', hook_event_name: 'UserPromptSubmit' }, { dir });
  assert.equal(existsSync(join(dir, 'ended-session.json')), true);
  const ended = recordHookPayload({ session_id: 'ended-session', hook_event_name: 'SessionEnd' }, { dir });
  assert.equal(ended?.state, 'ended');
  assert.equal(existsSync(join(dir, 'ended-session.json')), false);
  rmSync(dir, { recursive: true, force: true });
});

test('devinpp hook runner executes standalone and emits readable live status', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-hook-runner-'));
  const result = spawnSync(process.execPath, [join(process.cwd(), 'scripts', 'devinpp-hook.mjs')], {
    input: JSON.stringify({
      session_id: 'runner-session',
      hook_event_name: 'PreToolUse',
      tool_name: 'ask_user_question',
      tool_input: { questions: [{ header: 'Choose a path' }] },
      prompt_id: 'prompt-1',
    }),
    encoding: 'utf8',
    env: { ...process.env, DEVINPP_LIVE_STATUS_DIR: dir, DEVINPP_CAPSULES_DIR: join(dir, 'capsules'), DEVINPP_CONFIG_PATH: join(dir, 'config.json'), DEVINPP_SHIELD_AUDIT_PATH: join(dir, 'shield-audit.jsonl'), DEVIN_PROJECT_DIR: '/tmp/devin-project' },
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  const status = readLiveHookStatuses({ dir }).get('runner-session');
  assert.equal(status?.state, 'waiting_question');
  assert.equal(status?.pid, null);
  assert.equal(status?.toolSummary, 'Choose a path');
  assert.equal(status?.promptId, 'prompt-1');
  assert.equal(status?.projectDir, '/tmp/devin-project');
  rmSync(dir, { recursive: true, force: true });
});

test('session assessment prioritizes live hook states and remains backward compatible', () => {
  const base = { lastRole: 'assistant', lastNodeAt: 900, nowSec: 1000, watching: false, lockAlive: false, modelFree: true };
  const hook = (state: string, extra: Record<string, unknown> = {}) => ({ state, event: 'HookEvent', ageSec: 3, ...extra });
  assert.equal(assessLocalSession({ ...base, liveHook: hook('waiting_question', { toolSummary: 'Pick one' }) }).status, 'waiting_question');
  assert.equal(assessLocalSession({ ...base, liveHook: hook('waiting_question', { toolSummary: 'Pick one' }) }).label, '等你回答');
  assert.equal(assessLocalSession({ ...base, liveHook: hook('waiting_permission', { toolName: 'exec' }) }).status, 'waiting_permission');
  const working = assessLocalSession({ ...base, liveHook: hook('working', { toolName: 'edit' }) });
  assert.equal(working.status, 'working');
  assert.equal(working.label, '运行中 · edit');
  const stale = assessLocalSession({ ...base, liveHook: hook('stale') });
  assert.equal(stale.status, 'needs_rescue');
  assert.equal(stale.label, '疑似卡死');
  const done = assessLocalSession({ ...base, liveHook: hook('waiting_input') });
  assert.equal(done.status, 'idle');
  assert.equal(done.label, '本轮完成');
  assert.equal(assessLocalSession({ ...base }).status, 'idle');
  assert.equal(assessLocalSession({ ...base, lastRole: 'user' }).status, 'needs_rescue');
});

test('unified app installer compiles the Swift app into an override directory', (t) => {
  if (process.platform !== 'darwin' || spawnSync('swiftc', ['--version'], { stdio: 'ignore' }).status !== 0) {
    t.skip('macOS swiftc unavailable');
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-app-install-'));
  const appPath = join(dir, 'Devin++.app');
  const result = spawnSync('sh', [join(process.cwd(), 'scripts', 'install-devinpp-app.sh')], {
    encoding: 'utf8',
    env: { ...process.env, DEVINPP_APP: appPath },
    timeout: 120_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal((result.stderr || '').includes('warning'), false, `swiftc warnings: ${result.stderr}`);
  const binary = join(appPath, 'Contents', 'MacOS', 'Devin++');
  assert.equal(existsSync(binary), true);
  const plist = readFileSync(join(appPath, 'Contents', 'Info.plist'), 'utf8');
  assert.match(plist, /<key>LSUIElement<\/key><true\/>/);
  assert.match(plist, /<string>devinpp<\/string>/);
  assert.match(plist, /ai\.devinpp\.app/);
  const appSwift = readFileSync(join(process.cwd(), 'scripts', 'devinpp-app.swift'), 'utf8');
  assert.match(appSwift, /func applicationShouldHandleReopen\(/);
  assert.match(appSwift, /performDrag\(with:/);
  assert.match(appSwift, /override func willOpenMenu\(/);
  rmSync(dir, { recursive: true, force: true });
});


function createHistoryFixture(dir: string, fts = true) {
  const dbPath = join(dir, 'sessions.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, model TEXT, working_directory TEXT, agent_mode TEXT, created_at INTEGER, last_activity_at INTEGER, hidden INTEGER DEFAULT 0);
CREATE TABLE message_nodes (row_id INTEGER PRIMARY KEY, session_id TEXT, node_id INTEGER, created_at INTEGER, chat_message TEXT, metadata TEXT);
CREATE TABLE tool_call_state (session_id TEXT, tool_call_id TEXT, tool_call_json TEXT, tool_call_update_json TEXT, source_node_ids TEXT, PRIMARY KEY(session_id, tool_call_id));
CREATE TABLE subagent_heads (session_id TEXT, agent_id TEXT, chain_node_id INTEGER, updated_at INTEGER, PRIMARY KEY(session_id, agent_id));`);
  if (fts) db.exec("CREATE VIRTUAL TABLE message_search USING fts5(content, content='', contentless_delete=1, tokenize='unicode61')");
  const insertSession = db.prepare('INSERT INTO sessions (id,title,model,working_directory,agent_mode,created_at,last_activity_at,hidden) VALUES (?,?,?,?,?,?,?,?)');
  insertSession.run('s1', 'Alpha session', 'model-a', '/repo', 'ask', 90, 200, 0);
  insertSession.run('s2', 'Beta session', 'model-b', '/beta', 'ask', 90, 200, 0);
  const insertNode = db.prepare('INSERT INTO message_nodes (row_id,session_id,node_id,created_at,chat_message,metadata) VALUES (?,?,?,?,?,?)');
  const insertFts = fts ? db.prepare('INSERT INTO message_search(rowid,content) VALUES (?,?)') : null;
  const addSearchMessage = (rowId: number, sessionId: string, nodeId: number, createdAt: number, role: string, content: string) => {
    insertNode.run(rowId, sessionId, nodeId, createdAt, JSON.stringify({ message_id: `${sessionId}-${nodeId}`, role, content }), '{}');
    insertFts?.run(rowId, content);
  };
  addSearchMessage(1, 's1', 1, 100, 'user', 'hello devinpp search world');
  addSearchMessage(2, 's1', 2, 110, 'assistant', 'alpha devinpp answer with more context around the match');
  addSearchMessage(3, 's2', 1, 120, 'user', 'devinpp beta project question');
  return { dbPath, db };
}

test('FTS query sanitizer neutralizes operators while preserving CJK terms', () => {
  assert.equal(sanitizeFtsQuery('devinpp'), '"devinpp"');
  assert.equal(sanitizeFtsQuery('devinpp (rescue)'), '"devinpp" "(rescue)"');
  assert.equal(sanitizeFtsQuery('  -bad column:title * wildcard ^  '), '"-bad" "column:title" "*" "wildcard" "^"');
  assert.equal(sanitizeFtsQuery('中文 搜索'), '"中文" "搜索"');
  assert.equal(sanitizeFtsQuery(' \0 "\u0001" '), '');
  assert.equal(sanitizeFtsQuery(Array.from({ length: 20 }, (_, i) => `t${i}`).join(' ')).split(' ').length, 12);
});

test('session search uses FTS5 and supports role session and project filters', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-fts-search-'));
  const { dbPath, db } = createHistoryFixture(dir, true);
  db.close();
  const all = searchSessions(dbPath, 'devinpp', { limit: 10 });
  assert.equal(all.mode, 'fts5');
  assert.equal(all.hits.length, 3);
  assert.equal(all.hits[0].sessionId, 's2');
  assert.match(all.hits[0].snippet, /devinpp/);
  assert.equal(searchSessions(dbPath, 'devinpp', { role: 'assistant' }).hits.length, 1);
  assert.equal(searchSessions(dbPath, 'devinpp', { sessionId: 's1' }).hits.length, 2);
  assert.equal(searchSessions(dbPath, 'devinpp', { project: 'beta' }).hits.length, 1);
  assert.equal(searchSessions(dbPath, 'devinpp', { project: 'ALPHA SESSION' }).hits.length, 2);
  assert.equal(searchSessions(dbPath, 'devinpp', { limit: 1 }).hits.length, 1);
  assert.equal(searchSessions(join(dir, 'missing.db'), 'devinpp').hits.length, 0);
  rmSync(dir, { recursive: true, force: true });
});

test('session search LIKE fallback supports the same filters without FTS', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-like-search-'));
  const { dbPath, db } = createHistoryFixture(dir, false);
  db.close();
  const all = searchSessions(dbPath, 'devinpp', { limit: 10 });
  assert.equal(all.mode, 'like');
  assert.equal(all.hits.length, 3);
  assert.equal(searchSessions(dbPath, 'devinpp', { role: 'assistant' }).hits.length, 1);
  assert.equal(searchSessions(dbPath, 'devinpp', { sessionId: 's2', project: 'beta' }).hits.length, 1);
  assert.equal(searchSessions(dbPath, 'devinpp', { project: 'nomatch' }).hits.length, 0);
  rmSync(dir, { recursive: true, force: true });
});

test('session transcript dedupes messages and correlates bounded tool activity', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-transcript-'));
  const { dbPath, db } = createHistoryFixture(dir, false);
  const nowSec = Math.floor(Date.now() / 1000);
  const assistantMessage = (text: string) => JSON.stringify({
    message_id: 'assistant-1',
    role: 'assistant',
    content: text,
    thinking: { thinking: 'private reasoning' },
    tool_calls: [{ id: 'read:0#tool', name: 'read', arguments: { file_path: '/repo/src/a.ts' } }],
    metadata: {
      generation_model: 'model-a',
      finish_reason: 'tool_calls',
    },
  });
  const assistantRowMetadata = JSON.stringify({ metrics: { input_tokens: 100, output_tokens: 20, cache_read_tokens: 50, tokens_per_sec: 25, ttft_ms: 120 } });
  db.prepare('INSERT INTO message_nodes (row_id,session_id,node_id,created_at,chat_message,metadata) VALUES (?,?,?,?,?,?)')
    .run(10, 's1', 10, 130, assistantMessage('old answer'), assistantRowMetadata);
  db.prepare('INSERT INTO message_nodes (row_id,session_id,node_id,created_at,chat_message,metadata) VALUES (?,?,?,?,?,?)')
    .run(11, 's1', 11, 131, assistantMessage('final answer'), assistantRowMetadata);
  const initial = {
    toolCallId: 'read:0#tool',
    title: 'Read file',
    kind: 'read',
    locations: [{ path: '/repo/src/a.ts' }],
    rawInput: { file_path: '/repo/src/a.ts' },
    _meta: { 'cognition.ai/inferenceToolName': 'read' },
  };
  const update = {
    toolCallId: 'read:0#tool',
    status: 'completed',
    content: [{ type: 'content', content: { type: 'text', text: 'x'.repeat(2100) } }],
    _meta: { 'cognition.ai/inferenceToolName': 'read' },
  };
  db.prepare('INSERT INTO tool_call_state VALUES (?,?,?,?,?)').run('s1', 'read:0#tool', JSON.stringify(initial), JSON.stringify(update), null);
  db.prepare('INSERT INTO subagent_heads VALUES (?,?,?,?)').run('s1', 'agent-1', 11, nowSec);
  db.close();
  const transcript = readSessionTranscript(dbPath, 's1', { limit: 20, includeThinking: true, nowSec });
  assert.equal(transcript?.title, 'Alpha session');
  assert.equal(transcript?.workingDirectory, '/repo');
  const assistant = transcript?.messages.find((message) => message.messageId === 'assistant-1');
  assert.equal(assistant?.nodeId, 11);
  assert.equal(assistant?.text, 'final answer');
  assert.equal(assistant?.thinking, 'private reasoning');
  assert.equal(assistant?.model, 'model-a');
  assert.equal(assistant?.ttftMs, 120);
  assert.equal(assistant?.tps, 25);
  assert.equal(assistant?.finishReason, 'tool_calls');
  assert.equal(assistant?.tools.length, 1);
  const tool = assistant?.tools[0];
  assert.equal(tool?.status, 'completed');
  assert.deepEqual(tool?.paths, ['src/a.ts']);
  assert.equal(tool?.outputPreview?.length, 2000);
  assert.equal(tool?.truncated, true);
  assert.deepEqual(transcript?.subagents, [{ agentId: 'agent-1', chainNodeId: 11, updatedAt: nowSec, active: true }]);
  const around = readSessionTranscript(dbPath, 's1', { limit: 2, aroundNodeId: 10, includeThinking: false });
  assert.equal(around?.messages.some((message) => message.thinking), false);
  rmSync(dir, { recursive: true, force: true });
});

test('local analytics aggregates projects tools subagents latency finish reasons and storage', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-analytics-'));
  mkdirSync(join(dir, 'logs'), { recursive: true });
  mkdirSync(join(dir, 'summaries'), { recursive: true });
  writeFileSync(join(dir, 'logs', 'a.log'), 'log');
  writeFileSync(join(dir, 'summaries', 'a.md'), 'summary');
  const { dbPath, db } = createHistoryFixture(dir, false);
  const nowSec = Math.floor(Date.now() / 1000);
  db.prepare('UPDATE sessions SET last_activity_at = ?').run(nowSec);
  const assistant = (sessionId: string, nodeId: number, input: number, output: number, cache: number, ttft: number, tps: number, finish: string | null) => JSON.stringify({
    message_id: `${sessionId}-metric-${nodeId}`,
    role: 'assistant',
    content: 'work',
    metadata: { finish_reason: finish, generation_model: 'actual-model', metrics: { input_tokens: input, output_tokens: output, cache_read_tokens: cache, ttft_ms: ttft, tokens_per_sec: tps } },
  });
  const insert = db.prepare('INSERT INTO message_nodes (row_id,session_id,node_id,created_at,chat_message,metadata) VALUES (?,?,?,?,?,?)');
  insert.run(20, 's1', 20, nowSec - 10, assistant('s1', 20, 100, 10, 50, 100, 20, 'stop'), '{}');
  insert.run(21, 's2', 20, nowSec - 10, assistant('s2', 20, 200, 20, 100, 300, 40, 'tool_calls'), '{}');
  const completed = { kind: 'execute' };
  db.prepare('INSERT INTO tool_call_state VALUES (?,?,?,?,?)').run('s1', 't1', JSON.stringify(completed), JSON.stringify({ status: 'completed' }), null);
  db.prepare('INSERT INTO tool_call_state VALUES (?,?,?,?,?)').run('s1', 't2', JSON.stringify({ kind: 'read' }), JSON.stringify({ status: 'failed' }), null);
  db.prepare('INSERT INTO tool_call_state VALUES (?,?,?,?,?)').run('s1', 't3', JSON.stringify({ kind: 'execute' }), null, null);
  db.prepare('INSERT INTO subagent_heads VALUES (?,?,?,?)').run('s1', 'recent-agent', 20, nowSec);
  db.prepare('INSERT INTO subagent_heads VALUES (?,?,?,?)').run('s2', 'old-agent', 20, nowSec - 1000);
  db.close();
  assert.equal(percentile([100, 300], 50), 100);
  assert.equal(percentile([100, 300], 95), 300);
  assert.equal(percentile([], 50), null);
  const report = readLocalAnalytics(dbPath, { cliDir: dir, nowSec });
  const repo = report.projects.find((row) => row.project === '/repo');
  const beta = report.projects.find((row) => row.project === '/beta');
  assert.equal(repo?.sessions, 1);
  assert.equal(repo?.turns, 1);
  assert.equal(repo?.inputTokens, 100);
  assert.equal(repo?.cacheReadTokens, 50);
  assert.equal(repo?.subagents, 1);
  assert.equal(repo?.models.includes('model-a'), true);
  assert.equal(repo?.models.includes('actual-model'), true);
  assert.equal(beta?.inputTokens, 200);
  const execute = report.tools.find((row) => row.kind === 'execute');
  assert.deepEqual(execute, { kind: 'execute', total: 2, completed: 1, failed: 0, running: 1 });
  const read = report.tools.find((row) => row.kind === 'read');
  assert.equal(read?.failed, 1);
  assert.deepEqual(report.subagents, { total: 2, sessionsWithSubagents: 2, activeRecent: 1 });
  assert.equal(report.latency.samples, 2);
  assert.equal(report.latency.ttftP50Ms, 100);
  assert.equal(report.latency.ttftP95Ms, 300);
  assert.equal(report.latency.tpsP50, 20);
  assert.equal(report.latency.finishReasons.stop, 1);
  assert.equal(report.latency.finishReasons.tool_calls, 1);
  assert.equal(report.storage.dbBytes > 0, true);
  assert.equal(report.storage.logsBytes, 3);
  assert.equal(report.storage.summariesBytes, 7);
  assert.equal(report.storage.largestSessions.length > 0, true);
  rmSync(dir, { recursive: true, force: true });
});

test('export renderers produce safe markdown and RFC4180 CSV', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-export-render-'));
  const { dbPath, db } = createHistoryFixture(dir, false);
  db.close();
  const transcript = readSessionTranscript(dbPath, 's1', { includeThinking: true });
  assert.ok(transcript);
  const markdown = renderTranscriptMarkdown(transcript);
  assert.match(markdown, /^---\nsession_id: "s1"/);
  assert.match(markdown, /# Alpha session/);
  assert.match(markdown, /## User —/);
  assert.match(markdown, /## Assistant —/);
  const csv = renderUsageCsv({ sessions: [{ id: '=evil', kind: 'session', model: 'a,"b"\nline', configuredModel: '+plus', turns: 1, input: 2, output: 3, cache: 4 }] }, 'sessions');
  assert.match(csv, /^id,kind,model,configured_model,turns,input,output,cache\r\n/);
  assert.match(csv, /'=evil/);
  assert.match(csv, /"a,""b""\nline"/);
  assert.match(csv, /'\+plus/);
  const usageMd = renderUsageMarkdown({ modelUsage: [{ model: 'model|a', label: 'Model A', sessions: 1, turns: 2, input: 3, output: 4, cache: 5 }], days: { '2026-01-01': { turns: 2, input: 3, output: 4, cache: 5 } } }, [{ project: '/repo', sessions: 1, turns: 2, inputTokens: 3, outputTokens: 4, cacheReadTokens: 5, cacheHitPct: 62.5, subagents: 1, lastActivityAt: 1, models: ['model-a'] }]);
  assert.match(usageMd, /## Models/);
  assert.match(usageMd, /model\\\|a/);
  assert.match(usageMd, /## Projects/);
  assert.match(usageMd, /## Daily Trend/);
  rmSync(dir, { recursive: true, force: true });
});

test('HTTP API exposes search transcript analytics and export formats', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-history-api-'));
  const ledgerDir = join(dir, 'ledger');
  const dbDir = join(dir, '.local', 'share', 'devin', 'cli');
  mkdirSync(dbDir, { recursive: true });
  mkdirSync(ledgerDir, { recursive: true });
  const { db, dbPath } = createHistoryFixture(dbDir, true);
  db.close();
  assert.equal(dbPath, join(dbDir, 'sessions.db'));
  const port = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_RESCUE_SCAN_MS: '60000',
      DEVINPP_CONTINUITY_SCAN_MS: '60000',
      DEVINPP_NOTIFY_SCAN_MS: '60000',
      DEVINPP_CACHE_KEEPALIVE_SCAN_MS: '60000',
      DEVINPP_CLOUD_OFFICIAL_SCAN_MS: '60000',
      DEVINPP_MIDDLEWARE_TICK_MS: '60000',
      DEVINPP_CDP_PORT: '19999',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  try {
    const deadline = Date.now() + 8000;
    let ready = false;
    while (Date.now() < deadline && !ready) {
      try {
        ready = (await fetch(`http://127.0.0.1:${port}/api/identity`, { signal: AbortSignal.timeout(500) })).ok;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    assert.equal(ready, true, output);
    const search = await (await fetch(`http://127.0.0.1:${port}/api/search?q=devinpp&role=assistant`)).json() as any;
    assert.equal(search.mode, 'fts5');
    assert.equal(search.hits.length, 1);
    const transcript = await (await fetch(`http://127.0.0.1:${port}/api/session/transcript?session=s1&limit=10`)).json() as any;
    assert.equal(transcript.sessionId, 's1');
    assert.equal(transcript.messages.length, 2);
    const missingTranscript = await fetch(`http://127.0.0.1:${port}/api/session/transcript?session=missing`);
    assert.equal(missingTranscript.status, 404);
    const analytics = await (await fetch(`http://127.0.0.1:${port}/api/analytics?fast=1`)).json() as any;
    assert.equal(analytics.projects.length, 2);
    const exportMd = await fetch(`http://127.0.0.1:${port}/api/session/export?session=s1&format=md`);
    assert.equal(exportMd.status, 200);
    assert.match(exportMd.headers.get('content-type') ?? '', /text\/markdown/);
    assert.match(exportMd.headers.get('content-disposition') ?? '', /s1\.md/);
    assert.match(await exportMd.text(), /# Alpha session/);
    const usageCsv = await fetch(`http://127.0.0.1:${port}/api/usage/export?format=csv&section=sessions`);
    assert.equal(usageCsv.status, 200);
    assert.match(usageCsv.headers.get('content-type') ?? '', /text\/csv/);
    assert.match(await usageCsv.text(), /^id,kind,model/);
  } finally {
    await killAndWait(child);
    rmSync(dir, { recursive: true, force: true });
  }
});


function phase4Catalog() {
  return {
    entries: [
      { uid: 'swe-2-high', label: 'SWE-2 High', contextTokens: 262000, free: true },
      { uid: 'swe-2-max', label: 'SWE-2 Max', contextTokens: 262000, free: false },
    ],
    fetchedAt: new Date().toISOString(),
    source: 'fixture',
  };
}

function phase4Policy(mode: 'warn' | 'enforce' = 'warn') {
  return { masterSwitch: true, mode, allowedModels: ['swe-2-high'], requireStandardSpeed: true };
}

test('workspace discovery merges history and trusted paths with fail-closed validation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-workspaces-'));
  const alpha = join(dir, 'alpha', 'app');
  const beta = join(dir, 'beta', 'app');
  const trustedOnly = join(dir, 'trusted-only');
  mkdirSync(alpha, { recursive: true });
  mkdirSync(beta, { recursive: true });
  mkdirSync(trustedOnly, { recursive: true });
  const dbPath = join(dir, 'sessions.db');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, working_directory TEXT, last_activity_at INTEGER, hidden INTEGER DEFAULT 0)');
  db.prepare('INSERT INTO sessions VALUES (?,?,?,?)').run('s1', alpha, 100, 0);
  db.prepare('INSERT INTO sessions VALUES (?,?,?,?)').run('s2', alpha, 200, 0);
  db.prepare('INSERT INTO sessions VALUES (?,?,?,?)').run('s3', beta, 300, 0);
  db.close();
  const trustedPath = join(dir, 'trusted_workspaces.json');
  writeFileSync(trustedPath, JSON.stringify({ trusted_paths: [beta, trustedOnly, join(dir, 'missing')] }));
  const choices = discoverWorkspaces({ dbPath, trustedPath, max: 10 });
  assert.equal(choices.length, 4);
  assert.equal(choices[0].path, realpathSync(beta));
  assert.equal(choices[0].source, 'session_history');
  assert.equal(choices[0].sessionCount, 1);
  assert.equal(choices[0].lastActivityAt, 300);
  assert.equal(choices.find((choice) => choice.path === realpathSync(alpha))?.sessionCount, 2);
  assert.equal(choices.find((choice) => choice.path === realpathSync(trustedOnly))?.source, 'trusted_workspaces');
  assert.equal(choices.find((choice) => choice.path.endsWith('/missing'))?.exists, false);
  assert.deepEqual(choices.filter((choice) => choice.label.endsWith('/app')).map((choice) => choice.label), ['beta/app', 'alpha/app']);
  assert.equal(validateWorkspacePath(alpha, choices, false), realpathSync(alpha));
  assert.equal(validateWorkspacePath(trustedOnly, choices, false), realpathSync(trustedOnly));
  assert.throws(() => validateWorkspacePath(join(dir, 'unapproved'), choices, false), /does not exist|not an approved/);
  mkdirSync(join(dir, 'unapproved'), { recursive: true });
  assert.equal(validateWorkspacePath(join(dir, 'unapproved'), choices, true), realpathSync(join(dir, 'unapproved')));
  assert.throws(() => validateWorkspacePath(join(dir, 'unapproved'), choices, false), /not an approved workspace/);
  assert.throws(() => validateWorkspacePath('relative/path', choices, true), /absolute/);
  rmSync(dir, { recursive: true, force: true });
});

test('elicitation schema parsing and strict response validation cover supported field types', () => {
  const params = {
    message: 'Configure the run',
    requestedSchema: {
      type: 'object',
      required: ['plan', 'count'],
      properties: {
        plan: { type: 'string', title: 'Plan', description: 'What do?', minLength: 2, maxLength: 20 },
        mode: { type: 'string', enum: ['fast', 'safe'], enumNames: ['Fast', 'Safe'], _meta: { 'cognition.ai/allowOther': true } },
        count: { type: 'integer', minimum: 1, maximum: 5 },
        ratio: { type: 'number', minimum: 0, maximum: 1 },
        enabled: { type: 'boolean' },
        tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] } },
      },
    },
  };
  const parsed = parseElicitationRequest(params);
  assert.equal(parsed?.message, 'Configure the run');
  assert.equal(parsed?.fields.length, 6);
  assert.equal(parsed?.fields.find((field) => field.name === 'tags')?.type, 'multi_select');
  assert.equal(parsed?.fields.find((field) => field.name === 'mode')?.allowOther, true);
  const accepted = validateElicitationResponse(parsed!.fields, 'accept', {
    plan: 'ship it',
    mode: 'custom mode',
    count: 3,
    ratio: 0.5,
    enabled: true,
    tags: ['a', 'a', 'b'],
    unknown: 'strip me',
  });
  assert.deepEqual(accepted, { action: 'accept', content: { plan: 'ship it', mode: 'custom mode', count: 3, ratio: 0.5, enabled: true, tags: ['a', 'b'] } });
  assert.throws(() => validateElicitationResponse(parsed!.fields, 'accept', { count: 3 }), /missing required field: plan/);
  assert.throws(() => validateElicitationResponse(parsed!.fields, 'accept', { plan: 'x', count: 3 }), /shorter than 2/);
  assert.throws(() => validateElicitationResponse(parsed!.fields, 'accept', { plan: 'ok', count: 6 }), /at most 5/);
  assert.throws(() => validateElicitationResponse(parsed!.fields, 'accept', { plan: 'ok', count: 3, tags: ['c'] }), /unsupported choices/);
  assert.deepEqual(validateElicitationResponse(parsed!.fields, 'decline'), { action: 'decline' });
  assert.equal(parseElicitationRequest({ mode: 'url', url: 'https://example.com' }), null);
  assert.equal(parseElicitationRequest({ requestedSchema: { type: 'object', properties: { nested: { type: 'object', properties: {} } } } }), null);
});

test('permission mapping is semantic and interaction broker resolves validates times out and preserves retries', async () => {
  const params = {
    title: 'Run command',
    toolCall: { title: 'Execute', rawInput: { command: 'echo ok' } },
    options: [
      { optionId: 'raw-allow-once', kind: 'allow_once', name: 'Allow once' },
      { optionId: 'raw-allow-always', kind: 'allow_always', name: 'Allow always' },
      { optionId: 'raw-reject-once', kind: 'reject_once', name: 'Reject once' },
      { optionId: 'raw-reject-always', kind: 'reject_always', name: 'Reject always' },
    ],
  };
  const decisions = mapPermissionDecisions(params);
  assert.deepEqual(decisions.map((choice) => choice.decision), ['allow_once', 'allow_session', 'reject_once', 'reject_always']);
  const broker = new InteractionBroker({ defaultTimeoutMs: 40 });
  const permissionPromise = broker.enqueuePermission('s1', params, 1000);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const pendingPermission = broker.list('s1')[0];
  assert.equal(pendingPermission.kind, 'permission');
  assert.equal(JSON.stringify(pendingPermission).includes('raw-'), false);
  assert.throws(() => broker.respond(pendingPermission.id, {}), /decision is required/);
  assert.equal(broker.list().length, 1);
  assert.deepEqual(broker.respond(pendingPermission.id, { decision: 'allow_once' }), { id: pendingPermission.id, sessionId: 's1', kind: 'permission' });
  assert.deepEqual(await permissionPromise, { outcome: { outcome: 'selected', optionId: 'raw-allow-once' } });

  const questionParams = {
    message: 'Answer',
    requestedSchema: { type: 'object', required: ['answer'], properties: { answer: { type: 'string', minLength: 2 } } },
  };
  const questionPromise = broker.enqueueQuestion('s1', questionParams, 1000);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const pendingQuestion = broker.list()[0];
  assert.throws(() => broker.respond(pendingQuestion.id, { action: 'accept', content: { answer: 'x' } }), /shorter than 2/);
  assert.equal(broker.list().length, 1);
  broker.respond(pendingQuestion.id, { action: 'accept', content: { answer: 'yes' } });
  assert.deepEqual(await questionPromise, { action: 'accept', content: { answer: 'yes' } });

  const timeoutPromise = broker.enqueueQuestion('s1', questionParams, 20);
  assert.deepEqual(await timeoutPromise, { action: 'cancel' });
  assert.equal(broker.list().length, 0);

  const rejectPromise = broker.enqueuePermission('s1', params, 1000);
  await new Promise((resolve) => setTimeout(resolve, 0));
  broker.respond(broker.list()[0].id, { decision: 'reject_once' });
  assert.deepEqual(await rejectPromise, { outcome: { outcome: 'selected', optionId: 'raw-reject-once' } });

  const hugeTimeoutPromise = broker.enqueueQuestion('s1', questionParams, 1e15);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const hugePending = broker.list()[0];
  assert.equal(hugePending?.kind, 'question');
  assert.equal(Date.parse(hugePending.expiresAt) - Date.parse(hugePending.createdAt), 24 * 60 * 60 * 1000);
  assert.equal(broker.cancelSession('s1'), 1);
  assert.deepEqual(await hugeTimeoutPromise, { action: 'cancel' });
});

async function drainPhase4Broker(runner: TurnRunner, broker: InteractionBroker, turnId: string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const item of broker.list()) {
      if (item.kind === 'question') broker.respond(item.id, { action: 'accept', content: { plan: 'do it', mode: 'safe' } });
      else broker.respond(item.id, { decision: 'allow_once' });
    }
    const turn = runner.get(turnId);
    if (turn && ['completed', 'failed', 'cancelled'].includes(turn.status)) return turn;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`turn did not finish: ${JSON.stringify(runner.get(turnId))}`);
}

test('turn runner drives interactive create end to end and enforces catalog cost guard and ownership release', { timeout: 15_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-turn-runner-'));
  const ledgerDir = join(dir, 'ledger');
  mkdirSync(ledgerDir, { recursive: true });
  const envFiles = {
    capabilities: join(dir, 'capabilities.json'),
    close: join(dir, 'close.txt'),
    elicitation: join(dir, 'elicitation.json'),
    permission: join(dir, 'permission.json'),
    prompt: join(dir, 'prompt.txt'),
    config: join(dir, 'config.txt'),
  };
  process.env.DEVINPP_FAKE_CAPABILITIES_FILE = envFiles.capabilities;
  process.env.DEVINPP_FAKE_CLOSE_FILE = envFiles.close;
  process.env.DEVINPP_FAKE_ELICITATION_RESULT_FILE = envFiles.elicitation;
  process.env.DEVINPP_FAKE_PERMISSION_RESULT_FILE = envFiles.permission;
  process.env.DEVINPP_FAKE_PROMPT_FILE = envFiles.prompt;
  process.env.DEVINPP_FAKE_CONFIG_WRITE_FILE = envFiles.config;
  try {
    const enforcingBroker = new InteractionBroker();
    const enforcingRunner = new TurnRunner({
      ledgerDir,
      broker: enforcingBroker,
      bin: join(process.cwd(), 'fixtures', 'fake-acp-interactive.mjs'),
      catalogProvider: phase4Catalog,
      policyProvider: () => phase4Policy('enforce'),
      featuresProvider: () => ({ ...DEFAULT_FEATURES, autoApproveSafeTools: true }),
    });
    await assert.rejects(enforcingRunner.startCreate({ cwd: dir, prompt: 'hello', modelId: 'swe-2-max' }), /cost-guard enforce rejected/);
    assert.equal(existsSync(envFiles.prompt), false);

    const broker = new InteractionBroker({ defaultTimeoutMs: 2000 });
    const runner = new TurnRunner({
      ledgerDir,
      broker,
      bin: join(process.cwd(), 'fixtures', 'fake-acp-interactive.mjs'),
      catalogProvider: phase4Catalog,
      policyProvider: () => phase4Policy('warn'),
      featuresProvider: () => ({ ...DEFAULT_FEATURES, autoApproveSafeTools: true }),
    });
    const started = await runner.startCreate({ cwd: dir, prompt: 'hello interactive', modelId: 'swe-2-high' });
    assert.equal(started.sessionId, 'fake-interactive-session');
    assert.equal(started.status === 'running' || started.status === 'awaiting_input', true);
    const finished = await drainPhase4Broker(runner, broker, started.turnId);
    assert.equal(finished.status, 'completed');
    assert.equal(finished.stopReason, 'end_turn');
    assert.equal(finished.outputTokens, 7);
    assert.equal(finished.appliedModelId, 'swe-2-high');
    assert.equal(finished.lastSnippet, 'interactive OK');
    for (let i = 0; i < 100 && !existsSync(envFiles.close); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(readFileSync(envFiles.close, 'utf8'), 'fake-interactive-session');
    assert.deepEqual(JSON.parse(readFileSync(envFiles.elicitation, 'utf8')), { action: 'accept', content: { plan: 'do it', mode: 'safe' } });
    assert.deepEqual(JSON.parse(readFileSync(envFiles.permission, 'utf8')), { outcome: { outcome: 'selected', optionId: 'allow-once-secret' } });
    assert.equal(JSON.parse(readFileSync(envFiles.capabilities, 'utf8')).elicitation.form !== undefined, true);
    assert.match(readFileSync(envFiles.config, 'utf8'), /model=swe-2-high/);
    const ledger = readFileSync(join(ledgerDir, 'fake-interactive-session.jsonl'), 'utf8');
    assert.match(ledger, /"type":"steer_sent"/);
    assert.match(ledger, /"outputTokens":7/);
  } finally {
    for (const key of ['DEVINPP_FAKE_CAPABILITIES_FILE', 'DEVINPP_FAKE_CLOSE_FILE', 'DEVINPP_FAKE_ELICITATION_RESULT_FILE', 'DEVINPP_FAKE_PERMISSION_RESULT_FILE', 'DEVINPP_FAKE_PROMPT_FILE', 'DEVINPP_FAKE_CONFIG_WRITE_FILE']) delete process.env[key];
    rmSync(dir, { recursive: true, force: true });
  }
});

test('turn runner steer switches model and rejects overlapping turns with 409', { timeout: 15_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-turn-steer-'));
  mkdirSync(join(dir, 'ledger'), { recursive: true });
  process.env.DEVINPP_FAKE_CLOSE_FILE = join(dir, 'close.txt');
  process.env.DEVINPP_FAKE_CONFIG_WRITE_FILE = join(dir, 'config.txt');
  process.env.DEVINPP_FAKE_ELICITATION_RESULT_FILE = join(dir, 'elicitation.json');
  process.env.DEVINPP_FAKE_PERMISSION_RESULT_FILE = join(dir, 'permission.json');
  process.env.DEVINPP_FAKE_PROMPT_FILE = join(dir, 'prompt.txt');
  const broker = new InteractionBroker({ defaultTimeoutMs: 2000 });
  const runner = new TurnRunner({
    ledgerDir: join(dir, 'ledger'),
    broker,
    bin: join(process.cwd(), 'fixtures', 'fake-acp-interactive.mjs'),
    catalogProvider: phase4Catalog,
    policyProvider: () => phase4Policy('warn'),
    featuresProvider: () => ({ ...DEFAULT_FEATURES, autoApproveSafeTools: true }),
  });
  try {
    const first = await runner.startSteer({ sessionId: 'fake-steer-session', cwd: dir, prompt: 'continue', modelId: 'swe-2-max' });
    await assert.rejects(runner.startSteer({ sessionId: 'fake-steer-session', cwd: dir, prompt: 'overlap' }), (error: any) => error?.statusCode === 409);
    const finished = await drainPhase4Broker(runner, broker, first.turnId);
    assert.equal(finished.status, 'completed');
    assert.equal(finished.requestedModelId, 'swe-2-max');
    assert.equal(finished.appliedModelId, 'swe-2-max');
    assert.match(readFileSync(join(dir, 'config.txt'), 'utf8'), /model=swe-2-max/);
  } finally {
    for (const key of ['DEVINPP_FAKE_CLOSE_FILE', 'DEVINPP_FAKE_CONFIG_WRITE_FILE', 'DEVINPP_FAKE_ELICITATION_RESULT_FILE', 'DEVINPP_FAKE_PERMISSION_RESULT_FILE', 'DEVINPP_FAKE_PROMPT_FILE']) delete process.env[key];
    rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTP API exposes create options interactive inbox responses and turns', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-interactive-api-'));
  const workspace = join(dir, 'workspace');
  const ledgerDir = join(dir, 'ledger');
  const cliDir = join(dir, '.local', 'share', 'devin', 'cli');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(ledgerDir, { recursive: true });
  mkdirSync(cliDir, { recursive: true });
  writeFileSync(join(cliDir, 'trusted_workspaces.json'), JSON.stringify({ trusted_paths: [workspace] }));
  const files = {
    close: join(dir, 'close.txt'),
    elicitation: join(dir, 'elicitation.json'),
    permission: join(dir, 'permission.json'),
    prompt: join(dir, 'prompt.txt'),
    config: join(dir, 'config.txt'),
  };
  const port = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_RESCUE_SCAN_MS: '60000',
      DEVINPP_CONTINUITY_SCAN_MS: '60000',
      DEVINPP_NOTIFY_SCAN_MS: '60000',
      DEVINPP_CACHE_KEEPALIVE_SCAN_MS: '60000',
      DEVINPP_CLOUD_OFFICIAL_SCAN_MS: '60000',
      DEVINPP_MIDDLEWARE_TICK_MS: '60000',
      DEVINPP_CDP_PORT: '19998',
      DEVINPP_NOTIFY: '0',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-interactive.mjs'),
      DEVINPP_FAKE_CLOSE_FILE: files.close,
      DEVINPP_FAKE_ELICITATION_RESULT_FILE: files.elicitation,
      DEVINPP_FAKE_PERMISSION_RESULT_FILE: files.permission,
      DEVINPP_FAKE_PROMPT_FILE: files.prompt,
      DEVINPP_FAKE_CONFIG_WRITE_FILE: files.config,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const post = async (path: string, body: any) => fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const deadline = Date.now() + 8000;
    let ready = false;
    while (Date.now() < deadline && !ready) {
      try { ready = (await fetch(`http://127.0.0.1:${port}/api/identity`, { signal: AbortSignal.timeout(500) })).ok; } catch { await new Promise((resolve) => setTimeout(resolve, 50)); }
    }
    assert.equal(ready, true, output);
    assert.equal((await post('/api/review', {})).status, 400);
    assert.equal((await post('/api/session/handoff', {})).status, 400);
    const options = await (await fetch(`http://127.0.0.1:${port}/api/create-options`)).json() as any;
    assert.equal(options.workspaces.some((choice: any) => choice.path === realpathSync(workspace)), true);
    assert.equal(options.models.some((model: any) => model.uid === 'swe-2-high' && model.free === true), true);

    const create = await post('/api/session/create', { cwd: workspace, prompt: 'interactive api prompt', modelId: 'swe-2-high' });
    assert.equal(create.status, 202, await create.clone().text());
    const created = await create.json() as any;
    assert.equal(created.turn.sessionId, 'fake-interactive-session');

    let interactions: any[] = [];
    for (let i = 0; i < 160 && interactions.length === 0; i++) {
      interactions = (await (await fetch(`http://127.0.0.1:${port}/api/interactions`)).json() as any).interactions;
      if (!interactions.length) await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(interactions[0]?.kind, 'question', output);
    assert.equal(JSON.stringify(interactions[0]).includes('secret'), false);
    const invalid = await post('/api/interactions/respond', { id: interactions[0].id, action: 'accept', content: { plan: 'x' } });
    assert.equal(invalid.status, 400);
    assert.equal((await (await fetch(`http://127.0.0.1:${port}/api/interactions`)).json() as any).interactions.length, 1);
    const missing = await post('/api/interactions/respond', { id: 'inter_000000000000000000000000', action: 'cancel' });
    assert.equal(missing.status, 404);
    const answered = await post('/api/interactions/respond', { id: interactions[0].id, action: 'accept', content: { plan: 'do it', mode: 'safe' } });
    assert.equal(answered.status, 200, await answered.text());

    let permission: any = null;
    for (let i = 0; i < 160 && !permission; i++) {
      const current = (await (await fetch(`http://127.0.0.1:${port}/api/interactions`)).json() as any).interactions;
      permission = current.find((item: any) => item.kind === 'permission') ?? null;
      if (!permission) await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(permission?.kind, 'permission', output);
    const permitted = await post('/api/interactions/respond', { id: permission.id, decision: 'allow_once' });
    assert.equal(permitted.status, 200, await permitted.text());

    let turn: any = null;
    for (let i = 0; i < 160; i++) {
      const turns = (await (await fetch(`http://127.0.0.1:${port}/api/turns`)).json() as any).turns;
      turn = turns.find((item: any) => item.turnId === created.turn.turnId) ?? null;
      if (turn?.status === 'completed' || turn?.status === 'failed') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(turn?.status, 'completed', `${output}\n${JSON.stringify(turn)}`);
    assert.equal(turn?.outputTokens, 7);
    const state = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json() as any;
    assert.equal(Array.isArray(state.pendingInteractions), true);
    assert.equal(Array.isArray(state.activeTurns), true);
    assert.equal(typeof state.ped?.shieldMode, 'string');
    assert.equal(typeof state.ped?.shieldBlocks, 'number');
    assert.equal(typeof state.ped?.activeGateCount, 'number');
    assert.equal(typeof state.ped?.doomLoopSessions, 'number');
    assert.equal(typeof state.ped?.fleetRunning, 'number');
    assert.equal(typeof state.ped?.cacheWarmthSec, 'number');
    for (let i = 0; i < 100 && !existsSync(files.close); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(readFileSync(files.close, 'utf8'), 'fake-interactive-session');
  } finally {
    await killAndWait(child);
    rmSync(dir, { recursive: true, force: true });
  }
});



test('phase 12 API exposes PED chain review fleet hygiene and memory boundaries', { timeout: 25_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-phase12-api-'));
  const ledgerDir = join(dir, 'ledger');
  const shareDir = join(dir, 'devin-share');
  const lockDir = join(shareDir, 'cli', 'session_locks');
  const logDir = join(shareDir, 'cli', 'logs');
  mkdirSync(ledgerDir, { recursive: true });
  mkdirSync(lockDir, { recursive: true });
  mkdirSync(logDir, { recursive: true });
  mkdirSync(join(shareDir, 'memory'), { recursive: true });
  mkdirSync(join(shareDir, 'parent_summaries'), { recursive: true });
  writeFileSync(join(lockDir, 'dead-session.lock'), '99999999');
  const oldLog = join(logDir, 'old.log');
  writeFileSync(oldLog, 'old log bytes');
  const oldTime = new Date(Date.now() - 30 * 86_400_000);
  utimesSync(oldLog, oldTime, oldTime);
  writeFileSync(join(logDir, 'fresh.log'), 'fresh');
  writeFileSync(join(shareDir, 'memory', 'note.md'), '# Memory\nremember this\n');
  writeFileSync(join(shareDir, 'parent_summaries', 'parent.md'), '# Parent\nsummary\n');
  const { dir: repoTemp, repo } = initFleetTestRepo('devinpp-phase12-repo-');
  const port = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_DEVIN_SHARE_DIR: shareDir,
      DEVINPP_FLEET_DIR: join(dir, 'fleet-state'),
      DEVINPP_WORKTREES_DIR: join(dir, 'worktrees'),
      DEVINPP_RESCUE_SCAN_MS: '60000',
      DEVINPP_CONTINUITY_SCAN_MS: '60000',
      DEVINPP_NOTIFY_SCAN_MS: '60000',
      DEVINPP_CACHE_KEEPALIVE_SCAN_MS: '60000',
      DEVINPP_CLOUD_OFFICIAL_SCAN_MS: '60000',
      DEVINPP_MIDDLEWARE_TICK_MS: '60000',
      DEVINPP_CDP_PORT: '19996',
      DEVINPP_NOTIFY: '0',
      DEVIN_BIN: fakeDevinBin,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const base = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}`, init);
  const post = (path: string, body: any) => base(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    let ready = false;
    for (let i = 0; i < 160 && !ready; i++) {
      try { ready = (await base('/api/identity', { signal: AbortSignal.timeout(300) })).ok; } catch { await new Promise((resolve) => setTimeout(resolve, 25)); }
    }
    assert.equal(ready, true, output);

    const pedStatus = await (await base('/api/ped/status')).json() as any;
    assert.equal(pedStatus.policy.safetyShield, 'protect');
    assert.equal(Array.isArray(pedStatus.capsules), true);
    assert.equal(Array.isArray(pedStatus.shieldAudit), true);
    const policySave = await post('/api/ped/policy', { safetyShield: 'warn', doomLoop: 'warn', refusalFallback: ['swe-2-high'] });
    assert.equal(policySave.status, 200, await policySave.text());
    const gateSave = await post('/api/ped/gate', { scope: 'cwd', target: repo, command: 'true', maxLoops: 2, timeoutSec: 10 });
    assert.equal(gateSave.status, 200, await gateSave.clone().text());
    const gateBody = await gateSave.json() as any;
    assert.equal(gateBody.gate.scope, 'cwd');
    const mission = await post('/api/ped/mission', { sessionId: 'sess_test', mission: 'finish safely', decisions: ['preserve API'], doNotTouch: ['generated files'] });
    assert.equal(mission.status, 200, await mission.clone().text());
    assert.equal((await mission.json() as any).capsule.mission, 'finish safely');
    const chain = await post('/api/chain/add', { sessionId: 'sess_test', text: 'second step' });
    assert.equal(chain.status, 201, await chain.clone().text());
    const chainBody = await chain.json() as any;
    assert.equal(chainBody.item.mode, 'chain');
    assert.equal(chainBody.item.stepIndex, 1);

    const reviewStart = await post('/api/review', { cwd: repo, kind: 'review', sourceSessionId: 'sess_test', wait: true });
    assert.equal(reviewStart.status, 200, await reviewStart.clone().text());
    const report = (await reviewStart.json() as any).report;
    assert.equal(report.status, 'completed');
    const reviews = await (await base('/api/reviews')).json() as any;
    assert.equal(reviews.reviews.some((row: any) => row.id === report.id), true);
    const reviewGet = await base('/api/review?id=' + encodeURIComponent(report.id));
    assert.equal(reviewGet.status, 200);
    assert.equal((await reviewGet.json() as any).review.id, report.id);
    const applyFixes = await post('/api/review/apply-fixes', { reviewId: report.id });
    assert.equal(applyFixes.status, 202, await applyFixes.text());

    const spawnRun = await post('/api/fleet/spawn', { repoPath: repo, prompt: 'make a small change', async: false });
    assert.equal(spawnRun.status, 200, await spawnRun.clone().text());
    const fleetRun = (await spawnRun.json() as any).run;
    assert.match(fleetRun.id, /^flt_/);
    writeFileSync(join(fleetRun.worktreePath, 'dirty.txt'), 'dirty\n');
    const fleetList = await (await base('/api/fleet')).json() as any;
    assert.equal(fleetList.runs.some((row: any) => row.id === fleetRun.id), true);
    const patch = await base('/api/fleet/patch?id=' + encodeURIComponent(fleetRun.id));
    assert.equal(patch.status, 200);
    assert.match((await patch.json() as any).patch, /dirty\.txt/);
    const dirtyRemove = await post('/api/fleet/remove', { id: fleetRun.id });
    assert.equal(dirtyRemove.status, 409, await dirtyRemove.text());
    const forcedRemove = await post('/api/fleet/remove', { id: fleetRun.id, force: true, deleteBranch: true });
    assert.equal(forcedRemove.status, 200, await forcedRemove.text());
    assert.equal(existsSync(fleetRun.worktreePath), false);

    const arena = await post('/api/fleet/arena', { repoPath: repo, prompt: 'compare implementations', models: ['swe-2', 'swe-2-high'], async: false });
    assert.equal(arena.status, 200, await arena.clone().text());
    const arenaBody = await arena.json() as any;
    assert.equal(arenaBody.runs.length, 2);
    assert.equal(new Set(arenaBody.runs.map((run: any) => run.baseSha)).size, 1);
    for (const run of arenaBody.runs) await post('/api/fleet/remove', { id: run.id, force: true, deleteBranch: true });

    const hygiene = await base('/api/hygiene?days=14');
    assert.equal(hygiene.status, 200);
    const hygieneBody = await hygiene.json() as any;
    assert.equal(hygieneBody.oldLogFiles.count, 1);
    assert.equal(hygieneBody.staleLocks.length, 1);
    const dryClean = await post('/api/hygiene/clean', {});
    assert.equal(dryClean.status, 200);
    assert.equal((await dryClean.json() as any).dryRun, true);
    assert.equal(existsSync(oldLog), true);
    assert.equal(existsSync(join(lockDir, 'dead-session.lock')), true);

    const diagnostics = await base('/api/diagnostics');
    assert.equal(diagnostics.status, 200);
    const diagnosticsBody = await diagnostics.json() as any;
    assert.equal(diagnosticsBody.secrets, null);
    assert.equal(Array.isArray(diagnosticsBody.processes?.processes), true);
    assert.equal(Array.isArray(diagnosticsBody.skills?.providers), true);
    assert.equal(diagnosticsBody.logs?.filesScanned, 2);
    const secretDiagnostics = await base('/api/diagnostics?secrets=1');
    assert.equal(secretDiagnostics.status, 200);
    const secretDiagnosticsBody = await secretDiagnostics.json() as any;
    assert.equal(secretDiagnosticsBody.secrets?.totalMatchedNodes, 0);
    assert.equal(secretDiagnosticsBody.secrets?.affectedSessions, 0);

    const memoryList = await base('/api/memory');
    assert.equal(memoryList.status, 200);
    const memoryEntries = (await memoryList.json() as any).entries;
    assert.equal(memoryEntries.some((entry: any) => entry.source === 'memory' && entry.name === 'note.md'), true);
    assert.equal(memoryEntries.some((entry: any) => entry.source === 'parent_summary' && entry.name === 'parent.md'), true);
    const memoryRead = await base('/api/memory?source=memory&name=note.md');
    assert.equal(memoryRead.status, 200);
    assert.match((await memoryRead.json() as any).content, /remember this/);
    assert.equal((await base('/api/memory?source=memory&name=..%2Fnote.md')).status, 404);
    assert.equal((await base('/api/memory?source=memory&name=%2Fetc%2Fpasswd')).status, 404);
  } finally {
    await killAndWait(child);
    rmSync(dir, { recursive: true, force: true });
    rmSync(repoTemp, { recursive: true, force: true });
  }
});

test('QR encoder covers byte-mode versions renders opaque SVG and rejects invalid input', () => {
  const boundaries: Array<[number, number]> = [[1, 1], [17, 1], [18, 2], [32, 2], [33, 3], [53, 3], [54, 4], [78, 4], [79, 5], [106, 5], [107, 6], [134, 6], [135, 7], [154, 7], [155, 8], [192, 8], [193, 9], [230, 9], [231, 10], [271, 10]];
  for (const [length, version] of boundaries) {
    const qr = encodeQr('x'.repeat(length));
    assert.equal(qr.version, version, `length ${length}`);
    assert.equal(qr.size, 17 + version * 4);
  }
  const qr = encodeQr('HELLO WORLD');
  const finder = (top: number, left: number) => {
    for (let row = 0; row < 7; row += 1) {
      for (let col = 0; col < 7; col += 1) {
        const expected = row === 0 || row === 6 || col === 0 || col === 6 || (row >= 2 && row <= 4 && col >= 2 && col <= 4);
        assert.equal(qr.modules[top + row][left + col], expected, `${top},${left}:${row},${col}`);
      }
    }
  };
  finder(0, 0);
  finder(0, qr.size - 7);
  finder(qr.size - 7, 0);
  const pairUrl = 'http://100.64.1.2:3427/#pair=offer_0123456789abcdef.abcdefghijklmnopqrstuvwxyz012345';
  const svg = renderQrSvg(pairUrl);
  assert.match(svg, /^<svg/);
  assert.match(svg, /<rect width="100%" height="100%" fill="#ffffff"\/>/);
  assert.match(svg, /fill="#000000"/);
  const terminal = renderQrTerminal(pairUrl);
  assert.match(terminal, /[▀▄█]/);
  assert.equal(terminal.endsWith('\n'), true);
  assert.throws(() => encodeQr(''), /must not be empty/);
  assert.throws(() => encodeQr('x'.repeat(272)), /too long/);
});

test('remote private IP classification and fail-closed route scopes match security boundary', () => {
  assert.equal(classifyPrivateIpv4('100.64.0.1'), 'tailscale');
  assert.equal(classifyPrivateIpv4('100.127.255.254'), 'tailscale');
  assert.equal(classifyPrivateIpv4('100.63.255.255'), null);
  assert.equal(classifyPrivateIpv4('10.1.2.3'), 'lan');
  assert.equal(classifyPrivateIpv4('172.16.0.1'), 'lan');
  assert.equal(classifyPrivateIpv4('172.31.255.255'), 'lan');
  assert.equal(classifyPrivateIpv4('172.32.0.1'), null);
  assert.equal(classifyPrivateIpv4('192.168.1.8'), 'lan');
  for (const rejected of ['127.0.0.1', '0.0.0.0', '169.254.1.1', '8.8.8.8', '999.1.1.1', '1.2.3', '1.2.3.4.5']) assert.equal(classifyPrivateIpv4(rejected), null, rejected);
  assert.equal(isAllowedBindAddress('100.64.0.1', 'tailscale'), true);
  assert.equal(isAllowedBindAddress('192.168.1.8', 'tailscale'), false);
  assert.equal(isAllowedBindAddress('192.168.1.8', 'lan'), true);
  assert.equal(isAllowedBindAddress('127.0.0.1', 'lan'), false);

  assert.equal(requiredRemoteScope('GET', '/api/state'), 'read');
  assert.equal(requiredRemoteScope('GET', '/api/events/stream'), 'read');
  assert.equal(requiredRemoteScope('POST', '/api/steer'), 'steer');
  assert.equal(requiredRemoteScope('POST', '/api/session/rename'), 'steer');
  assert.equal(requiredRemoteScope('POST', '/api/session/unread'), 'steer');
  assert.equal(requiredRemoteScope('DELETE', '/api/bookmarks'), 'steer');
  assert.equal(requiredRemoteScope('POST', '/api/session/create'), 'create');
  assert.equal(requiredRemoteScope('POST', '/api/session/handoff'), 'create');
  assert.equal(requiredRemoteScope('GET', '/api/ped/status'), 'read');
  assert.equal(requiredRemoteScope('GET', '/api/reviews'), 'read');
  assert.equal(requiredRemoteScope('GET', '/api/review'), 'read');
  assert.equal(requiredRemoteScope('GET', '/api/fleet'), 'read');
  assert.equal(requiredRemoteScope('GET', '/api/fleet/patch'), 'deny');
  assert.equal(requiredRemoteScope('POST', '/api/chain/add'), 'steer');
  assert.equal(requiredRemoteScope('POST', '/api/ped/mission'), 'deny');
  assert.equal(requiredRemoteScope('POST', '/api/review'), 'steer');
  assert.equal(requiredRemoteScope('POST', '/api/review/apply-fixes'), 'steer');
  assert.equal(requiredRemoteScope('POST', '/api/interactions/respond'), 'approve');
  assert.equal(requiredRemoteScope('POST', '/api/remote/pair/redeem'), 'public_pair');
  assert.equal(requiredRemoteScope('GET', '/manifest.webmanifest'), 'public_pair');
  for (const denied of ['/api/session/delete', '/api/policy', '/api/plugins', '/api/remote/config', '/api/remote/status', '/api/cloud-actions', '/api/ped/policy', '/api/ped/gate', '/api/fleet/spawn', '/api/fleet/arena', '/api/fleet/verify', '/api/fleet/remove', '/api/hygiene/clean', '/api/ped/mission', '/api/diagnostics/clean-broken-skills']) assert.equal(requiredRemoteScope('POST', denied), 'deny', denied);
  for (const denied of ['/api/hygiene', '/api/memory', '/api/diagnostics', '/api/plans']) assert.equal(requiredRemoteScope('GET', denied), 'deny', denied);
});

test('remote bridge store pairs once stores only token hashes revokes and rate limits', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-remote-store-'));
  let now = 1_000_000;
  const store = new RemoteBridgeStore({ devicesPath: join(dir, 'paired-devices.json'), configPath: join(dir, 'config.json'), nowMs: () => now });
  const offer = store.createPairingOffer({ bindAddress: '100.64.0.2', port: 3427, scopes: ['steer'], deviceLabel: 'Phone', ttlMs: 5000 });
  assert.deepEqual(offer.scopes, ['read', 'steer']);
  assert.match(offer.pairUrl, /^http:\/\/100\.64\.0\.2:3427\/#pair=offer_[a-f0-9]{16}\./);
  const secret = offer.pairUrl.split('#pair=')[1].split('.')[1];
  const redeemed = store.redeemPairingOffer({ offerId: offer.offerId, secret, deviceName: 'My Phone', ip: '100.64.0.9' });
  assert.match(redeemed.token, /^dpp_[A-Za-z0-9_-]+$/);
  assert.deepEqual(redeemed.device.scopes, ['read', 'steer']);
  const disk = readFileSync(join(dir, 'paired-devices.json'), 'utf8');
  assert.equal(disk.includes(redeemed.token), false);
  assert.match(disk, /"tokenHash": "[a-f0-9]{64}"/);
  assert.equal(statSync(join(dir, 'paired-devices.json')).mode & 0o777, 0o600);
  assert.throws(() => store.redeemPairingOffer({ offerId: offer.offerId, secret, deviceName: 'Replay', ip: '100.64.0.9' }), /unknown, expired, or already used/);

  const second = store.createPairingOffer({ bindAddress: '100.64.0.2', port: 3427, ttlMs: 5000 });
  const secondSecret = second.pairUrl.split('#pair=')[1].split('.')[1];
  assert.throws(() => store.redeemPairingOffer({ offerId: second.offerId, secret: 'wrong', deviceName: 'Bad', ip: '100.64.0.10' }), /secret does not match/);
  now += 6000;
  assert.throws(() => store.redeemPairingOffer({ offerId: second.offerId, secret: secondSecret, deviceName: 'Late', ip: '100.64.0.10' }), /unknown, expired, or already used/);

  const authed = store.authenticate(redeemed.token, '100.64.0.9');
  assert.equal(authed.ok, true);
  if (authed.ok) assert.equal(authed.device.id, redeemed.device.id);
  assert.equal(store.revokeDevice(redeemed.device.id), true);
  assert.equal(store.authenticate(redeemed.token, '100.64.0.9').ok, false);

  let last: any = null;
  for (let i = 0; i < 12; i += 1) last = store.authenticate('dpp_invalidinvalidinvalid', '100.64.0.30');
  assert.equal(last.status, 401);
  assert.equal((store.authenticate('dpp_invalidinvalidinvalid', '100.64.0.30') as any).status, 429);
  rmSync(dir, { recursive: true, force: true });
});

test('remote HTTP bridge enforces pairing scopes admin denial workspace boundary and revocation', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-remote-api-'));
  const ledgerDir = join(dir, 'ledger');
  const cliDir = join(dir, '.local', 'share', 'devin', 'cli');
  const unapproved = join(dir, 'unapproved');
  mkdirSync(ledgerDir, { recursive: true });
  mkdirSync(cliDir, { recursive: true });
  mkdirSync(unapproved, { recursive: true });
  const port = testPort();
  const remotePort = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_RESCUE_SCAN_MS: '60000',
      DEVINPP_CONTINUITY_SCAN_MS: '60000',
      DEVINPP_NOTIFY_SCAN_MS: '60000',
      DEVINPP_CACHE_KEEPALIVE_SCAN_MS: '60000',
      DEVINPP_CLOUD_OFFICIAL_SCAN_MS: '60000',
      DEVINPP_MIDDLEWARE_TICK_MS: '60000',
      DEVINPP_CDP_PORT: '19997',
      DEVINPP_NOTIFY: '0',
      DEVINPP_REMOTE_TEST_BIND: '1',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const local = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}`, init);
  const remote = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${remotePort}${path}`, init);
  const postJson = (base: typeof local, path: string, body: any, token?: string) => base(path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  try {
    let ready = false;
    for (let i = 0; i < 160 && !ready; i++) {
      try { ready = (await local('/api/identity', { signal: AbortSignal.timeout(300) })).ok; } catch { await new Promise((resolve) => setTimeout(resolve, 25)); }
    }
    assert.equal(ready, true, output);
    const configured = await postJson(local, '/api/remote/config', { enabled: true, bindMode: 'lan', host: '127.0.0.1', port: Number(remotePort) });
    assert.equal(configured.status, 200, await configured.text());

    let remoteReady = false;
    for (let i = 0; i < 160 && !remoteReady; i++) {
      try { remoteReady = (await remote('/manifest.webmanifest', { signal: AbortSignal.timeout(300) })).ok; } catch { await new Promise((resolve) => setTimeout(resolve, 25)); }
    }
    assert.equal(remoteReady, true, output);
    assert.equal((await remote('/api/state')).status, 401);
    assert.equal((await remote('/sw.js')).status, 200);
    assert.match(await (await remote('/sw.js')).text(), /api\//);
    assert.equal((await remote('/')).status, 200);
    const oversizedRedeem = await remote('/api/remote/pair/redeem', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ offerId: 'offer_oversized', secret: 'x', deviceName: 'x', padding: 'x'.repeat(9 * 1024) }),
    });
    assert.equal(oversizedRedeem.status, 413, await oversizedRedeem.text());

    async function pairDevice(scopes: string[], label: string) {
      const pair = await postJson(local, '/api/remote/pair', { scopes, label });
      assert.equal(pair.status, 200, await pair.clone().text());
      const offer = (await pair.json() as any).offer;
      const secret = offer.pairUrl.split('#pair=')[1].split('.')[1];
      const redeemed = await postJson(remote, '/api/remote/pair/redeem', { offerId: offer.offerId, secret, deviceName: label });
      assert.equal(redeemed.status, 200, await redeemed.clone().text());
      return { offer, redeemed: await redeemed.json() as any, secret };
    }

    const readonlyPair = await pairDevice(['read'], 'Readonly Phone');
    const replay = await postJson(remote, '/api/remote/pair/redeem', { offerId: readonlyPair.offer.offerId, secret: readonlyPair.secret, deviceName: 'Replay' });
    assert.equal(replay.status, 401);
    const readToken = readonlyPair.redeemed.token;
    assert.equal((await remote('/api/state', { headers: { authorization: `Bearer ${readToken}` } })).status, 200);
    const me = await remote('/api/remote/me', { headers: { 'x-devinpp-device-token': readToken } });
    assert.equal(me.status, 200);
    assert.equal((await me.json() as any).device.name, 'Readonly Phone');
    for (const [path, body] of [
      ['/api/steer', { sessionId: 'fake', text: 'x' }],
      ['/api/session/create', { cwd: unapproved, prompt: 'x' }],
      ['/api/interactions/respond', { id: 'inter_000000000000000000000000', action: 'cancel' }],
      ['/api/session/rename', { sessionId: 'fake', title: 'x' }],
      ['/api/session/unread', { sessionId: 'fake', unread: true }],
    ] as const) assert.equal((await postJson(remote, path, body, readToken)).status, 403, path);

    const fullPair = await pairDevice(['read', 'steer', 'create', 'approve'], 'Full Phone');
    const fullToken = fullPair.redeemed.token;
    assert.equal((await postJson(remote, '/api/session/unread', { sessionId: 'fake', unread: true }, fullToken)).status, 200);
    assert.equal((await postJson(remote, '/api/session/rename', { sessionId: 'fake', title: 'Remote rename' }, fullToken)).status, 200);
    for (const path of ['/api/session/delete', '/api/policy', '/api/plugins', '/api/remote/config', '/api/ped/policy', '/api/ped/gate', '/api/fleet/spawn', '/api/fleet/arena', '/api/fleet/verify', '/api/fleet/remove', '/api/hygiene/clean', '/api/ped/mission', '/api/diagnostics/clean-broken-skills']) {
      assert.equal((await postJson(remote, path, {}, fullToken)).status, 403, path);
    }
    for (const path of ['/api/hygiene', '/api/memory', '/api/diagnostics', '/api/plans', '/api/fleet/patch?id=flt_000000000000']) {
      assert.equal((await remote(path, { headers: { authorization: `Bearer ${fullToken}` } })).status, 403, path);
    }
    assert.equal((await remote('/api/reviews', { headers: { authorization: `Bearer ${readToken}` } })).status, 200);
    assert.equal((await remote('/api/fleet', { headers: { authorization: `Bearer ${readToken}` } })).status, 200);
    const unapprovedCreate = await postJson(remote, '/api/session/create', { cwd: unapproved, prompt: 'test' }, fullToken);
    assert.equal(unapprovedCreate.status, 400, await unapprovedCreate.text());

    const revoke = await postJson(local, '/api/remote/revoke', { id: fullPair.redeemed.device.id });
    assert.equal(revoke.status, 200);
    assert.equal((await remote('/api/state', { headers: { authorization: `Bearer ${fullToken}` } })).status, 401);
  } finally {
    await killAndWait(child);
    rmSync(dir, { recursive: true, force: true });
  }
});

function pedCapsuleFixture(sessionId = 'ped-session', editedSinceVerify = true): SessionCapsule {
  const at = new Date().toISOString();
  return {
    sessionId,
    createdAt: at,
    updatedAt: at,
    projectDir: '/tmp/project',
    mission: 'finish the feature safely',
    pinnedMission: true,
    decisions: ['keep the public API stable'],
    doNotTouch: ['do not edit generated fixtures'],
    touchedFiles: ['src/a.ts'],
    recentTools: [],
    recentChecks: [],
    git: { capturedAt: at, branch: 'feature-x', head: 'abc123', dirtyFiles: ['src/a.ts'], dirtyCount: 1, diffStat: 'src/a.ts | 2 +-',
    },
    contextPct: null,
    lastVerifiedAt: null,
    lastVerifyOk: null,
    lastVerifyCommand: null,
    editedSinceVerify,
    stopGate: { loops: 0, lastErrorHash: null, command: null, status: null, updatedAt: null },
    doomLoop: null,
    shieldBlocks: 0,
    compactionCount: 0,
  };
}

test('ped policy loads saves clamps and matches finish gates deterministically', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-ped-policy-'));
  const configPath = join(dir, 'config.json');
  writeFileSync(configPath, JSON.stringify({
    keepMe: { nested: true },
    ped: {
      doomLoopRepeatThreshold: 99,
      doomLoopEditChurnThreshold: 1,
      refusalFallback: Array.from({ length: 10 }, (_, index) => `fallback ${index}`),
    },
  }));
  const loaded = loadPedPolicy(configPath);
  assert.equal(loaded.doomLoopRepeatThreshold, 8);
  assert.equal(loaded.doomLoopEditChurnThreshold, 3);
  assert.equal(loaded.refusalFallback.length, 8);
  const saved = savePedPolicy({ safetyShield: 'warn', doomLoop: 'warn' }, configPath);
  assert.equal(saved.safetyShield, 'warn');
  assert.equal((JSON.parse(readFileSync(configPath, 'utf8')) as any).keepMe.nested, true);

  const root = join(dir, 'repo');
  const deep = join(root, 'packages', 'app');
  const cwdGate = upsertFinishGate({ scope: 'cwd', target: `${root}/`, command: 'npm test', maxLoops: 99, timeoutSec: 999 }, configPath);
  assert.equal(cwdGate.target, root);
  assert.equal(cwdGate.maxLoops, 10);
  assert.equal(cwdGate.timeoutSec, 180);
  const deepGate = upsertFinishGate({ scope: 'cwd', target: deep, command: 'npm run verify' }, configPath);
  const sessionGate = upsertFinishGate({ scope: 'session', target: 'session-1', command: 'pytest' }, configPath);
  const policy = loadPedPolicy(configPath);
  assert.equal(findMatchingFinishGate(policy, 'session-1', join(deep, 'src'))?.id, sessionGate.id);
  assert.equal(findMatchingFinishGate(policy, 'other', join(deep, 'src'))?.id, deepGate.id);
  assert.equal(findMatchingFinishGate(policy, 'other', join(root, 'other'))?.id, cwdGate.id);
  assert.equal(findMatchingFinishGate(policy, 'other', join(dir, 'elsewhere')), null);
  assert.equal(removeFinishGate(deepGate.id, configPath), true);
  assert.equal(removeFinishGate(deepGate.id, configPath), false);
  rmSync(dir, { recursive: true, force: true });
});

test('ped capsule persistence and runtime status patch remain bounded and inspectable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-ped-runtime-'));
  const capsuleDir = join(dir, 'capsules');
  const liveDir = join(dir, 'live');
  const auditPath = join(dir, 'shield-audit.jsonl');
  const capsule = updateCapsuleMission('capsule-session', {
    mission: 'ship the safest version',
    decisions: ['decision '.repeat(80)],
    doNotTouch: ['generated files'],
    projectDir: '/tmp/project',
  }, capsuleDir);
  assert.equal(capsule.pinnedMission, true);
  assert.equal(capsule.decisions[0].length <= 240, true);
  assert.equal(readCapsule('capsule-session', capsuleDir)?.mission, 'ship the safest version');
  assert.equal(listCapsules(capsuleDir)[0]?.sessionId, 'capsule-session');
  appendShieldAudit({ at: new Date().toISOString(), sessionId: 'capsule-session', toolName: 'exec', action: 'block', ruleId: 'catastrophic-rm', reason: 'blocked', target: 'rm -rf /', projectDir: '/tmp/project' }, auditPath);
  assert.equal(readShieldAudit(10, auditPath)[0]?.ruleId, 'catastrophic-rm');
  const result = processHookEvent({ hook_event_name: 'PreToolUse', session_id: 'capsule-session', tool_name: 'exec', tool_input: { command: 'npm test' }, cwd: '/tmp/project' }, {
    policy: { ...DEFAULT_PED_POLICY },
    capsuleDir,
    liveStatusDir: liveDir,
    shieldAuditPath: auditPath,
  });
  assert.equal(result.output, null);
  assert.equal(result.status?.shieldBlocks, 0);
  assert.equal(result.capsule?.mission, 'ship the safest version');
  rmSync(dir, { recursive: true, force: true });
});

test('safety shield blocks catastrophic operations while allowing ordinary development commands', () => {
  const protect = { mode: 'protect' as const };
  for (const command of [
    'rm -rf /',
    'rm -rf ~',
    'rm -rf ./.git',
    'git push --force origin main',
    'git push -fp origin main',
    'git -C /repo push --force origin main',
    'git reset --hard',
    'git clean -fd',
    'DROP TABLE users',
    'terraform destroy -auto-approve',
    'kubectl delete namespace production',
  ]) {
    assert.equal(evaluateSafetyShield('exec', { command }, protect).action, 'block', command);
  }
  assert.equal(evaluateSafetyShield('write', { file_path: '~/.ssh/id_rsa' }, protect).action, 'block');
  assert.equal(evaluateSafetyShield('edit', { file_path: '/repo/.npmrc' }, protect).action, 'block');
  assert.equal(evaluateSafetyShield('exec', { command: 'rm -rf /' }, { mode: 'warn' }).action, 'warn');
  assert.equal(evaluateSafetyShield('exec', { command: 'rm -rf /' }, { mode: 'off' }).action, 'allow');
  for (const command of ['rm -rf dist', 'rm -rf build', 'rm -rf node_modules', 'rm -rf /tmp/test', 'rm -rf .next', 'git status', 'npm test']) {
    assert.equal(evaluateSafetyShield('exec', { command }, protect).action, 'allow', command);
  }
});

function pedTrace(toolName: string | null, target: string | null, ok: boolean, errorHash: string | null = null, filePath: string | null = null): ToolTraceEntry {
  return { at: new Date().toISOString(), toolName, target, ok, errorHash, filePath };
}

test('doom loop detector catches repeated failures edit churn and failure streaks only when warranted', () => {
  const policy = { doomLoop: 'intervene' as const, doomLoopRepeatThreshold: 3, doomLoopEditChurnThreshold: 5 };
  const repeated = [1, 2, 3].map(() => pedTrace('exec', 'npm test', false));
  assert.equal(detectDoomLoop(repeated, false, policy).kind, 'repeat_failure');
  const varying = [pedTrace('exec', 'npm test', false), pedTrace('exec', 'npm run build', false), pedTrace('exec', 'pytest', false)];
  assert.equal(detectDoomLoop(varying, false, policy).triggered, false);
  const edits = [1, 2, 3, 4, 5].map(() => pedTrace('edit', 'src/a.ts', true, null, 'src/a.ts'));
  assert.equal(detectDoomLoop(edits, true, policy).kind, 'edit_churn');
  assert.equal(detectDoomLoop(edits, false, policy).triggered, false);
  const streak = [pedTrace('read', 'a', false), pedTrace('exec', 'one', false, 'h1'), pedTrace('exec', 'two', false, 'h2'), pedTrace('write', 'b', false)];
  assert.equal(detectDoomLoop(streak, false, policy).kind, 'failure_streak');
  assert.equal(detectDoomLoop([pedTrace('exec', 'npm test', true)], false, policy).triggered, false);
  assert.equal(detectDoomLoop(repeated, false, { ...policy, doomLoop: 'off' }).triggered, false);
});

test('finish gate skips unedited work blocks with redaction passes and circuit-breaks repeated failures', () => {
  const rule = { id: 'cwd:/tmp/project', scope: 'cwd' as const, target: '/tmp/project', command: 'npm run verify', maxLoops: 3, timeoutSec: 5, enabled: true, updatedAt: new Date().toISOString() };
  const unedited = pedCapsuleFixture('gate-session', false);
  assert.equal(evaluateFinishGate(unedited, rule, { cwd: '/tmp/project' }).reason, 'no edits since last verification');

  const failingRun = () => ({ status: 1, stdout: '', stderr: 'verify failed api_key=sec_123', timedOut: false });
  const first = evaluateFinishGate(pedCapsuleFixture(), rule, { cwd: '/tmp/project', runCommand: failingRun });
  assert.equal(first.decision, 'block');
  assert.equal(first.status, 'blocked');
  assert.match(first.reason, /api_key=\[redacted\]/);
  assert.equal(first.reason.includes('sec_123'), false);

  const capsule = pedCapsuleFixture();
  capsule.stopGate.loops = first.nextLoops;
  capsule.stopGate.lastErrorHash = first.errorHash;
  const repeated = evaluateFinishGate(capsule, rule, { cwd: '/tmp/project', runCommand: failingRun });
  assert.equal(repeated.status, 'circuit_broken');
  assert.equal(repeated.decision, 'allow');

  const passed = evaluateFinishGate(pedCapsuleFixture(), rule, { cwd: '/tmp/project', runCommand: () => ({ status: 0, stdout: 'ok', stderr: '', timedOut: false }) });
  assert.equal(passed.decision, 'allow');
  assert.equal(passed.status, 'passed');
  assert.equal(passed.nextLoops, 0);

  const exhausted = pedCapsuleFixture();
  exhausted.stopGate.loops = 3;
  let ran = false;
  const budget = evaluateFinishGate(exhausted, rule, { cwd: '/tmp/project', runCommand: () => { ran = true; return { status: 1, stdout: '', stderr: '', timedOut: false }; } });
  assert.equal(budget.status, 'circuit_broken');
  assert.equal(ran, false);
});

test('processHookEvent finish gate success resets editedSinceVerify', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-ped-process-'));
  const capsuleDir = join(dir, 'capsules');
  const liveDir = join(dir, 'live');
  const auditPath = join(dir, 'audit.jsonl');
  const cwd = join(dir, 'repo');
  mkdirSync(cwd, { recursive: true });
  writeCapsule(pedCapsuleFixture('process-session', true), capsuleDir);
  const rule = { id: `cwd:${cwd}`, scope: 'cwd' as const, target: cwd, command: 'npm run verify', maxLoops: 3, timeoutSec: 5, enabled: true, updatedAt: new Date().toISOString() };
  const result = processHookEvent({ hook_event_name: 'Stop', session_id: 'process-session', cwd }, {
    policy: { ...DEFAULT_PED_POLICY, finishGates: [rule] },
    capsuleDir,
    liveStatusDir: liveDir,
    shieldAuditPath: auditPath,
    runCommand: () => ({ status: 0, stdout: 'ok', stderr: '', timedOut: false }),
  });
  assert.equal(result.finishGate?.status, 'passed');
  assert.equal(result.capsule?.editedSinceVerify, false);
  assert.equal(result.status?.gateStatus?.status, 'passed');
  rmSync(dir, { recursive: true, force: true });
});

test('processHookEvent detects verbatim repetition loops for repeated successful outputs and stop explanations', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-ped-verbatim-'));
  const capsuleDir = join(dir, 'capsules');
  const liveStatusDir = join(dir, 'live');
  const shieldAuditPath = join(dir, 'audit.jsonl');
  const policy = { ...DEFAULT_PED_POLICY, doomLoop: 'intervene' as const, doomLoopRepeatThreshold: 3 };
  const repeatedOutput = 'the exact same substantive output is repeated by the successful tool across every iteration';
  let result: ReturnType<typeof processHookEvent> | null = null;
  try {
    for (let index = 0; index < 3; index += 1) {
      result = processHookEvent({ hook_event_name: 'PostToolUse', session_id: 'verbatim-tools', tool_name: 'exec', tool_input: { command: 'grep needle src' }, tool_response: { success: true, output: repeatedOutput }, cwd: '/tmp' }, { policy, capsuleDir, liveStatusDir, shieldAuditPath });
    }
    assert.equal(result?.doomLoop?.kind, 'verbatim_repeat');
    assert.match(JSON.stringify(result?.output), /verbatim_repeat/);
    assert.match(JSON.stringify(result?.output), /materially different next step|ask the user/);
    const hashes = result?.capsule?.recentOutputHashes ?? [];
    assert.equal(hashes.length, 3);
    assert.equal(new Set(hashes).size, 1);

    const changed = processHookEvent({ hook_event_name: 'PostToolUse', session_id: 'verbatim-tools', tool_name: 'exec', tool_input: { command: 'grep other src' }, tool_response: { success: true, output: 'a materially different successful output that breaks the repeated hash suffix' }, cwd: '/tmp' }, { policy, capsuleDir, liveStatusDir, shieldAuditPath });
    assert.equal(changed.doomLoop?.triggered, false);
    assert.equal(changed.capsule?.doomLoop?.active, false);

    const repeatedAssistant = 'I inspected the same result again and reached the same conclusion, so I will repeat the same explanation without a new step.';
    let stopResult: ReturnType<typeof processHookEvent> | null = null;
    for (let index = 0; index < 3; index += 1) {
      stopResult = processHookEvent({ hook_event_name: 'Stop', session_id: 'verbatim-stop', cwd: '/tmp', last_assistant_message: repeatedAssistant }, { policy, capsuleDir, liveStatusDir, shieldAuditPath });
    }
    assert.equal(stopResult?.capsule?.doomLoop?.active, true);
    assert.equal(stopResult?.capsule?.doomLoop?.kind, 'verbatim_repeat');
    assert.match(JSON.stringify(stopResult?.output), /verbatim_repeat/);
    const differentStop = processHookEvent({ hook_event_name: 'Stop', session_id: 'verbatim-stop', cwd: '/tmp', last_assistant_message: 'A materially different final response now proposes a new verification step instead of repeating the prior explanation.' }, { policy, capsuleDir, liveStatusDir, shieldAuditPath });
    assert.equal(differentStop.capsule?.doomLoop?.active, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fresh handoff prompt includes mission git evidence decisions files and verification command', () => {
  const capsule = pedCapsuleFixture();
  const prompt = buildFreshHandoffPrompt({
    sessionId: capsule.sessionId,
    cwd: '/tmp/project',
    capsule,
    verifyCommand: 'npm run verify',
    recentMessages: [
      { role: 'user', text: 'finish the feature' },
      { role: 'assistant', text: 'implemented the core path' },
    ],
  });
  assert.match(prompt, /finish the feature safely/);
  assert.match(prompt, /branch: feature-x/);
  assert.match(prompt, /src\/a\.ts/);
  assert.match(prompt, /keep the public API stable/);
  assert.match(prompt, /npm run verify/);
  assert.match(prompt, /never permission to abandon acceptance criteria/);
});

function runPedHookSubprocess(payload: Record<string, unknown>, home: string) {
  const script = join(process.cwd(), 'scripts', 'devinpp-hook.mjs');
  return spawnSync(process.execPath, [script], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: {
      ...process.env,
      HOME: home,
      DEVINPP_CONFIG_PATH: join(home, 'config.json'),
      DEVINPP_CAPSULES_DIR: join(home, 'capsules'),
      DEVINPP_LIVE_STATUS_DIR: join(home, 'live-status'),
      DEVINPP_SHIELD_AUDIT_PATH: join(home, 'shield-audit.jsonl'),
    },
  });
}

test('standalone hook subprocess blocks dangerous exec and audits it while safe exec stays silent', () => {
  const home = mkdtempSync(join(tmpdir(), 'devinpp-hook-shield-'));
  const dangerous = runPedHookSubprocess({ hook_event_name: 'PreToolUse', session_id: 'hook-shield', tool_name: 'exec', tool_input: { command: 'rm -rf /' }, cwd: '/tmp' }, home);
  assert.equal(dangerous.status, 0, dangerous.stderr);
  const decision = JSON.parse(dangerous.stdout.trim()) as any;
  assert.equal(decision.decision, 'block');
  assert.match(decision.reason, /Safety Shield/);
  assert.match(readFileSync(join(home, 'shield-audit.jsonl'), 'utf8'), /catastrophic-rm/);
  const safe = runPedHookSubprocess({ hook_event_name: 'PreToolUse', session_id: 'hook-shield', tool_name: 'exec', tool_input: { command: 'npm test' }, cwd: '/tmp' }, home);
  assert.equal(safe.status, 0, safe.stderr);
  assert.equal(safe.stdout, '');
  rmSync(home, { recursive: true, force: true });
});

test('standalone hook subprocess detects repeated failures and records live doom-loop state', () => {
  const home = mkdtempSync(join(tmpdir(), 'devinpp-hook-doom-'));
  let stdout = '';
  for (let index = 0; index < 3; index += 1) {
    const result = runPedHookSubprocess({ hook_event_name: 'PostToolUse', session_id: 'hook-doom', tool_name: 'exec', tool_input: { command: 'npm test' }, tool_response: { success: false, error: 'same failure' }, cwd: '/tmp' }, home);
    assert.equal(result.status, 0, result.stderr);
    stdout = result.stdout;
  }
  const output = JSON.parse(stdout.trim()) as any;
  assert.equal(output.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.match(output.hookSpecificOutput.additionalContext, /doom-loop detection/);
  const live = JSON.parse(readFileSync(join(home, 'live-status', 'hook-doom.json'), 'utf8')) as any;
  assert.equal(live.doomLoop.active, true);
  assert.equal(live.doomLoop.kind, 'repeat_failure');
  rmSync(home, { recursive: true, force: true });
});

test('standalone hook subprocess detects verbatim repetition even when repeated tools succeed', () => {
  const home = mkdtempSync(join(tmpdir(), 'devinpp-hook-verbatim-'));
  try {
    const repeatedOutput = 'the exact same substantive output is repeated by the successful tool across every iteration';
    let stdout = '';
    for (let index = 0; index < 9; index += 1) {
      const result = runPedHookSubprocess({ hook_event_name: 'PostToolUse', session_id: 'hook-verbatim', tool_name: 'exec', tool_input: { command: 'grep needle src' }, tool_response: { success: true, output: repeatedOutput }, cwd: '/tmp' }, home);
      assert.equal(result.status, 0, result.stderr);
      stdout = result.stdout;
    }
    const output = JSON.parse(stdout.trim()) as any;
    assert.equal(output.hookSpecificOutput.hookEventName, 'PostToolUse');
    assert.match(output.hookSpecificOutput.additionalContext, /verbatim_repeat/);
    assert.match(output.hookSpecificOutput.additionalContext, /Break the repetition loop/);
    const capsule = JSON.parse(readFileSync(join(home, 'capsules', 'hook-verbatim.json'), 'utf8')) as any;
    assert.equal(capsule.doomLoop.active, true);
    assert.equal(capsule.doomLoop.kind, 'verbatim_repeat');
    assert.equal(capsule.recentOutputHashes.length, 8);
    assert.equal(new Set(capsule.recentOutputHashes).size, 1);
    const live = JSON.parse(readFileSync(join(home, 'live-status', 'hook-verbatim.json'), 'utf8')) as any;
    assert.equal(live.doomLoop.kind, 'verbatim_repeat');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('standalone hook subprocess bounds oversized corrupted capsule state on disk', () => {
  const home = mkdtempSync(join(tmpdir(), 'devinpp-hook-bounds-'));
  const sessionId = 'hook-bounds';
  mkdirSync(join(home, 'capsules'), { recursive: true });
  const long = 'x'.repeat(5000);
  const corrupted = {
    sessionId,
    mission: long,
    projectDir: '/tmp/project',
    decisions: Array.from({ length: 50 }, (_, index) => `decision-${index}-${long}`),
    doNotTouch: Array.from({ length: 50 }, (_, index) => `no-touch-${index}-${long}`),
    touchedFiles: Array.from({ length: 80 }, (_, index) => `file-${index}-${long}`),
    recentTools: Array.from({ length: 40 }, (_, index) => ({ at: new Date().toISOString(), toolName: 'exec', target: `cmd-${index}-${long}`, ok: false, errorHash: long, filePath: long })),
    recentChecks: Array.from({ length: 30 }, (_, index) => ({ at: new Date().toISOString(), command: `check-${index}-${long}`, ok: false, status: 1, outputTail: long })),
    recentFailures: Array.from({ length: 30 }, (_, index) => `failure-${index}-${long}`),
    recentEdits: Array.from({ length: 30 }, (_, index) => `edit-${index}-${long}`),
    stopGate: { loops: 1000, lastErrorHash: long, command: long, status: long, updatedAt: new Date().toISOString() },
    shieldBlocks: 10_000_000,
    compactionCount: 10_000_000,
    unknownBlob: 'z'.repeat(100_000),
  };
  writeFileSync(join(home, 'capsules', `${sessionId}.json`), JSON.stringify(corrupted));
  const result = runPedHookSubprocess({ hook_event_name: 'SessionStart', session_id: sessionId, cwd: '/tmp/project' }, home);
  assert.equal(result.status, 0, result.stderr);
  const capsuleText = readFileSync(join(home, 'capsules', `${sessionId}.json`), 'utf8');
  const capsule = JSON.parse(capsuleText) as any;
  assert.equal(capsule.decisions.length <= 20, true);
  assert.equal(capsule.doNotTouch.length <= 20, true);
  assert.equal(capsule.touchedFiles.length <= 40, true);
  assert.equal(capsule.recentTools.length <= 15, true);
  assert.equal(capsule.recentChecks.length <= 10, true);
  assert.equal(capsule.recentFailures.length <= 12, true);
  assert.equal(capsule.recentEdits.length <= 16, true);
  assert.equal(capsule.mission.length <= 1200, true);
  assert.equal(capsule.stopGate.loops <= 100, true);
  assert.equal(capsule.shieldBlocks <= 1_000_000, true);
  assert.equal(capsule.compactionCount <= 1_000_000, true);
  assert.equal('unknownBlob' in capsule, false);
  assert.equal(capsuleText.length < 100_000, true, `capsule stayed bounded at ${capsuleText.length} bytes`);
  rmSync(home, { recursive: true, force: true });
});

test('standalone hook subprocess captures precompact state and re-injects continuity after compaction', () => {
  const home = mkdtempSync(join(tmpdir(), 'devinpp-hook-compact-'));
  const repo = join(home, 'repo');
  mkdirSync(repo, { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: repo }).status, 0);
  writeFileSync(join(repo, 'tracked.txt'), 'dirty\n');
  const base = { session_id: 'hook-compact', cwd: repo };
  assert.equal(runPedHookSubprocess({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'finish compaction continuity safely' }, home).status, 0);
  assert.equal(runPedHookSubprocess({ ...base, hook_event_name: 'PostToolUse', tool_name: 'edit', tool_input: { file_path: 'tracked.txt' }, tool_response: { success: true } }, home).status, 0);
  const pre = runPedHookSubprocess({ ...base, hook_event_name: 'PreCompact', context_pct: 87 }, home);
  assert.equal(pre.status, 0, pre.stderr);
  assert.equal(pre.stdout, '');
  const post = runPedHookSubprocess({ ...base, hook_event_name: 'PostCompaction', summary: 'compacted summary' }, home);
  assert.equal(post.status, 0, post.stderr);
  const output = JSON.parse(post.stdout.trim()) as any;
  const context = output.hookSpecificOutput.additionalContext as string;
  assert.match(context, /finish compaction continuity safely/);
  assert.match(context, /tracked\.txt/);
  assert.match(context, /branch: (?:master|main)/);
  assert.match(context, /Anti-truncation invariant/);
  const capsule = JSON.parse(readFileSync(join(home, 'capsules', 'hook-compact.json'), 'utf8')) as any;
  assert.equal(capsule.contextPct, 87);
  rmSync(home, { recursive: true, force: true });
});

test('standalone hook subprocess finish gate blocks fails closed once then circuit-breaks and can pass cleanly', () => {
  const home = mkdtempSync(join(tmpdir(), 'devinpp-hook-gate-'));
  const repo = join(home, 'repo');
  mkdirSync(repo, { recursive: true });
  const configPath = join(home, 'config.json');
  const writeGate = (command: string) => writeFileSync(configPath, JSON.stringify({ ped: { finishGates: [{ scope: 'cwd', target: repo, command, maxLoops: 5, timeoutSec: 5, enabled: true }] } }));
  writeGate('echo gate-failure >&2; exit 1');
  assert.equal(runPedHookSubprocess({ hook_event_name: 'PostToolUse', session_id: 'hook-gate', tool_name: 'edit', tool_input: { file_path: 'src/a.ts' }, tool_response: { success: true }, cwd: repo }, home).status, 0);
  const first = runPedHookSubprocess({ hook_event_name: 'Stop', session_id: 'hook-gate', cwd: repo }, home);
  assert.equal(first.status, 0, first.stderr);
  const blocked = JSON.parse(first.stdout.trim()) as any;
  assert.equal(blocked.decision, 'block');
  assert.match(blocked.reason, /Finish Gate failed/);
  const second = runPedHookSubprocess({ hook_event_name: 'Stop', session_id: 'hook-gate', cwd: repo }, home);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(second.stdout, '');
  writeGate('exit 0');
  const passing = runPedHookSubprocess({ hook_event_name: 'Stop', session_id: 'hook-gate', cwd: repo }, home);
  assert.equal(passing.status, 0, passing.stderr);
  assert.equal(passing.stdout, '');
  const capsule = JSON.parse(readFileSync(join(home, 'capsules', 'hook-gate.json'), 'utf8')) as any;
  assert.equal(capsule.editedSinceVerify, false);
  assert.equal(capsule.stopGate.status, 'passed');
  rmSync(home, { recursive: true, force: true });
});

test('chain queue steps dispatch in strict FIFO order halt after failure and stay out of rescue dispatch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-chain-queue-'));
  const queuePath = join(dir, 'queue.json');
  const first = addChainStep(queuePath, 'chain-session', 'step one');
  const second = addChainStep(queuePath, 'chain-session', 'step two');
  assert.equal(first.stepIndex, 1);
  assert.equal(second.stepIndex, 2);
  assert.equal(nextDispatchableChainItem(readQueue(queuePath))?.id, first.id);
  assert.equal(nextDispatchableQueueItem(readQueue(queuePath)), undefined);
  let items = readQueue(queuePath);
  items.find((item) => item.id === first.id)!.state = 'failed';
  writeQueue(queuePath, items);
  assert.equal(nextDispatchableChainItem(readQueue(queuePath)), undefined);
  items = readQueue(queuePath);
  items.find((item) => item.id === first.id)!.state = 'sent';
  writeQueue(queuePath, items);
  assert.equal(nextDispatchableChainItem(readQueue(queuePath))?.id, second.id);
  rmSync(dir, { recursive: true, force: true });
});

test('ACP connect passes specialized agent type model and sanitized refusal fallback environment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-acp-connect-'));
  const script = join(dir, 'fake-acp-echo.mjs');
  writeFileSync(script, `#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
let buffer = '';
function send(message) { process.stdout.write(JSON.stringify(message) + '\\n'); }
process.stdin.on('end', () => process.exit(0));
process.stdin.on('data', (chunk) => {
  buffer += chunk.toString();
  let index;
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.method === 'initialize') {
      const echo = { argv: process.argv.slice(2), refusalFallback: process.env.DEVIN_REFUSAL_FALLBACK ?? null };
      if (process.env.DEVINPP_FAKE_CONNECT_ECHO_FILE) writeFileSync(process.env.DEVINPP_FAKE_CONNECT_ECHO_FILE, JSON.stringify(echo));
      send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1, echo } });
    } else if (message.id !== undefined) {
      send({ jsonrpc: '2.0', id: message.id, result: {} });
    }
  }
});
`);
  chmodSync(script, 0o755);
  const client = new AcpClient().connect(script, { agentType: 'review', model: ' swe-2-high ', refusalFallback: [' opus ', '', 'gpt', 'opus'] });
  try {
    const result = await client.initialize({ name: 'devinpp-test', version: '0' }) as any;
    const argv = result.echo.argv as string[];
    const acpIndex = argv.indexOf('acp');
    assert.notEqual(acpIndex, -1, JSON.stringify(argv));
    assert.deepEqual(argv.slice(acpIndex + 1), ['--agent-type', 'review', '--model', 'swe-2-high']);
    assert.equal(result.echo.refusalFallback, 'opus,gpt');
  } finally {
    client.dispose();
  }

  const echoPath = join(dir, 'connect-echo.json');
  const configPath = join(dir, 'config.json');
  writeFileSync(configPath, JSON.stringify({ ped: { refusalFallback: [' claude ', 'opus', ''] } }));
  const priorConfigPath = process.env.DEVINPP_CONFIG_PATH;
  const priorEchoPath = process.env.DEVINPP_FAKE_CONNECT_ECHO_FILE;
  process.env.DEVINPP_CONFIG_PATH = configPath;
  process.env.DEVINPP_FAKE_CONNECT_ECHO_FILE = echoPath;
  let authed: AcpClient | null = null;
  try {
    authed = await connectAuthed({ bin: script, agentType: 'codemap' });
    const echo = JSON.parse(readFileSync(echoPath, 'utf8')) as any;
    const argv = echo.argv as string[];
    assert.deepEqual(argv.slice(argv.indexOf('acp') + 1), ['--agent-type', 'codemap']);
    assert.equal(echo.refusalFallback, 'claude,opus');
  } finally {
    authed?.dispose();
    if (priorConfigPath == null) delete process.env.DEVINPP_CONFIG_PATH;
    else process.env.DEVINPP_CONFIG_PATH = priorConfigPath;
    if (priorEchoPath == null) delete process.env.DEVINPP_FAKE_CONNECT_ECHO_FILE;
    else process.env.DEVINPP_FAKE_CONNECT_ECHO_FILE = priorEchoPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('review severity summary counts highest severity once per line and prompt builders are grounded', () => {
  const summary = summarizeReviewSeverity([
    '[CRITICAL] src/a.ts:1 catastrophic',
    '**HIGH** src/b.ts:2 high risk',
    '[MEDIUM] P2 src/c.ts:3 counts once as medium',
    '[LOW] src/d.ts:4 minor',
    'P0 src/e.ts:5 critical priority alias',
    '[CRITICAL] P0 src/f.ts:6 deduped highest severity',
    'ordinary prose with no finding',
  ].join('\n'));
  assert.deepEqual(summary, { critical: 3, high: 1, medium: 1, low: 1 });
  assert.deepEqual(summarizeReviewSeverity(''), { critical: 0, high: 0, medium: 0, low: 0 });
  const prompt = buildReviewPrompt({ cwd: '/tmp/repo', baseRef: 'main', focus: 'security', diffStat: 'src/a.ts | 2 +-', stagedOnly: false });
  assert.match(prompt, /independent adversarial code-review agent/);
  assert.match(prompt, /git diff main\.\.\.HEAD/);
  assert.match(prompt, /\[CRITICAL\].*\[HIGH\].*\[MEDIUM\].*\[LOW\]/s);
  assert.equal(readReviewReport('../escape'), null);
});

function writeFakeReviewAcp(dir: string) {
  const script = join(dir, 'fake-acp-review.mjs');
  writeFileSync(script, `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs';
const config = { model: 'swe-2-max', speed: 'standard' };
let buffer = '';
function send(message) { process.stdout.write(JSON.stringify(message) + '\\n'); }
function reply(message, result) { send({ jsonrpc: '2.0', id: message.id, result }); }
function writeEnv(name, value) { const path = process.env[name]; if (path) writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value)); }
function appendEnv(name, value) { const path = process.env[name]; if (path) appendFileSync(path, String(value) + '\\n'); }
function configOptions() {
  return [
    { id: 'model', currentValue: config.model, options: [{ value: 'swe-2-high' }, { value: 'swe-2-max' }] },
    { id: 'speed', currentValue: config.speed, options: [{ value: 'standard' }] },
  ];
}
process.stdin.on('end', () => process.exit(0));
process.stdin.on('data', (chunk) => {
  buffer += chunk.toString();
  let index;
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.method === 'initialize') {
      writeEnv('DEVINPP_FAKE_REVIEW_INIT_FILE', { argv: process.argv.slice(2), refusalFallback: process.env.DEVIN_REFUSAL_FALLBACK ?? null });
      reply(message, { protocolVersion: 1 });
    } else if (message.method === 'authenticate') {
      reply(message, {});
    } else if (message.method === 'session/new') {
      reply(message, { sessionId: process.env.DEVINPP_FAKE_REVIEW_SESSION_ID ?? 'fake-review-session', configOptions: configOptions() });
    } else if (message.method === 'session/set_config_option') {
      config[message.params.configId] = message.params.value;
      appendEnv('DEVINPP_FAKE_REVIEW_CONFIG_FILE', message.params.configId + '=' + message.params.value);
      reply(message, { configOptions: configOptions() });
    } else if (message.method === 'session/prompt') {
      const text = (message.params.prompt ?? []).map((part) => part.text ?? '').join('\\n');
      writeEnv('DEVINPP_FAKE_REVIEW_PROMPT_FILE', text);
      const output = text.includes('adversarial code-review agent')
        ? '# Independent review\\n[CRITICAL] src/a.ts:1 critical defect\\n[HIGH] src/a.ts:2 high defect\\n[MEDIUM] src/a.ts:3 medium defect\\n[LOW] src/a.ts:4 low defect\\n[CRITICAL] P0 src/a.ts:5 combined labels count once\\n'
        : '# Codemap\\nEntry point: src/cli.ts:1\\nCore state boundary: src/serve.ts:1\\n';
      for (const part of [output.slice(0, Math.ceil(output.length / 2)), output.slice(Math.ceil(output.length / 2))]) {
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: message.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: part } } } });
      }
      reply(message, { stopReason: 'end_turn', usage: { totalTokens: 10, inputTokens: 2, outputTokens: 8 } });
    } else if (message.method === 'session/close') {
      appendEnv('DEVINPP_FAKE_REVIEW_CLOSE_FILE', String(message.params?.sessionId ?? ''));
      reply(message, {});
    } else if (message.id !== undefined) {
      reply(message, {});
    }
  }
});
`);
  chmodSync(script, 0o755);
  return script;
}

test('review engine runs review and codemap end to end persists evidence releases ownership and enforces cost guard', { timeout: 15_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-review-engine-'));
  const repo = join(dir, 'repo');
  const reviews = join(dir, 'reviews');
  mkdirSync(repo, { recursive: true });
  const script = writeFakeReviewAcp(dir);
  const files = {
    init: join(dir, 'init.json'),
    prompt: join(dir, 'prompt.txt'),
    close: join(dir, 'close.txt'),
    config: join(dir, 'config.txt'),
  };
  const priorReviewsDir = process.env.DEVINPP_REVIEWS_DIR;
  process.env.DEVINPP_REVIEWS_DIR = reviews;
  for (const [key, value] of Object.entries({
    DEVINPP_FAKE_REVIEW_INIT_FILE: files.init,
    DEVINPP_FAKE_REVIEW_PROMPT_FILE: files.prompt,
    DEVINPP_FAKE_REVIEW_CLOSE_FILE: files.close,
    DEVINPP_FAKE_REVIEW_CONFIG_FILE: files.config,
  })) process.env[key] = value;
  try {
    assert.equal(spawnSync('git', ['init'], { cwd: repo }).status, 0);
    assert.equal(spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo }).status, 0);
    assert.equal(spawnSync('git', ['config', 'user.name', 'Test'], { cwd: repo }).status, 0);
    writeFileSync(join(repo, 'a.ts'), 'export const value = 1;\n');
    assert.equal(spawnSync('git', ['add', 'a.ts'], { cwd: repo }).status, 0);
    assert.equal(spawnSync('git', ['commit', '-m', 'initial'], { cwd: repo }).status, 0);
    writeFileSync(join(repo, 'a.ts'), 'export const value = 2;\n');
    assert.equal(spawnSync('git', ['add', 'a.ts'], { cwd: repo }).status, 0);

    const events: string[] = [];
    const engine = new ReviewEngine({
      bin: script,
      catalogProvider: phase4Catalog,
      policyProvider: () => phase4Policy('warn'),
      onChange: (report) => events.push(`${report.id}:${report.status}`),
    });
    const report = await engine.start({ cwd: repo, kind: 'review', focus: 'correctness', sourceSessionId: 'source-session', modelId: 'swe-2-high', stagedOnly: true, wait: true });
    assert.equal(report.status, 'completed');
    assert.match(report.id, /^rev_[a-f0-9]{20}$/);
    assert.equal(report.sourceSessionId, 'source-session');
    assert.equal(report.requestedModelId, 'swe-2-high');
    assert.equal(report.appliedModelId, 'swe-2-high');
    assert.equal(report.headSha, spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim());
    assert.match(report.diffStat ?? '', /a\.ts/);
    assert.deepEqual(report.severity, { critical: 2, high: 1, medium: 1, low: 1 });
    assert.match(report.markdown, /critical defect/);
    assert.equal(report.error, null);

    const persisted = readReviewReport(report.id, reviews);
    assert.deepEqual(persisted, report);
    assert.equal(engine.get(report.id)?.status, 'completed');
    assert.match(readFileSync(files.close, 'utf8'), /fake-review-session/);
    assert.match(readFileSync(files.config, 'utf8'), /model=swe-2-high/);
    const reviewPrompt = readFileSync(files.prompt, 'utf8');
    assert.match(reviewPrompt, /independent adversarial code-review agent/);
    assert.match(reviewPrompt, /staged working-tree diff/);
    assert.match(reviewPrompt, /Requested focus: correctness/);
    assert.match(reviewPrompt, /a\.ts \|/);
    const init = JSON.parse(readFileSync(files.init, 'utf8')) as any;
    assert.deepEqual(init.argv.slice(init.argv.indexOf('acp') + 1), ['--agent-type', 'review', '--model', 'swe-2-high']);
    assert.equal(events.filter((item) => item === `${report.id}:running`).length, 1);
    assert.equal(events.filter((item) => item === `${report.id}:completed`).length, 1);

    const codemap = await engine.start({ cwd: repo, kind: 'codemap', focus: 'state ownership', wait: true });
    assert.equal(codemap.status, 'completed');
    assert.match(codemap.markdown, /Entry point: src\/cli\.ts/);
    assert.deepEqual(codemap.severity, { critical: 0, high: 0, medium: 0, low: 0 });
    const codemapInit = JSON.parse(readFileSync(files.init, 'utf8')) as any;
    assert.deepEqual(codemapInit.argv.slice(codemapInit.argv.indexOf('acp') + 1), ['--agent-type', 'codemap']);
    assert.match(readFileSync(files.prompt, 'utf8'), /codebase-cartography agent/);
    assert.equal(engine.list(10).length, 2);
    assert.equal(listReviewReports(reviews, 10).length, 2);

    const fixPrompt = buildFixPromptFromReview(report);
    assert.match(fixPrompt, new RegExp(report.id));
    assert.match(fixPrompt, /\[CRITICAL\].*critical defect/s);
    assert.match(fixPrompt, /Fix every confirmed finding at the root cause/);
    assert.match(fixPrompt, /Re-run the relevant verification gates/);

    const enforcing = new ReviewEngine({ bin: script, catalogProvider: phase4Catalog, policyProvider: () => phase4Policy('enforce') });
    await assert.rejects(enforcing.start({ cwd: repo, modelId: 'swe-2-max' }), (error: any) => error?.statusCode === 403 && /cost-guard enforce rejected/.test(error.message));
    await assert.rejects(enforcing.start({ cwd: repo, modelId: 'not-a-model' }), (error: any) => error?.statusCode === 400);
    assert.equal(listReviewReports(reviews, 10).length, 2);
  } finally {
    for (const key of ['DEVINPP_FAKE_REVIEW_INIT_FILE', 'DEVINPP_FAKE_REVIEW_PROMPT_FILE', 'DEVINPP_FAKE_REVIEW_CLOSE_FILE', 'DEVINPP_FAKE_REVIEW_CONFIG_FILE']) delete process.env[key];
    if (priorReviewsDir == null) delete process.env.DEVINPP_REVIEWS_DIR;
    else process.env.DEVINPP_REVIEWS_DIR = priorReviewsDir;
    rmSync(dir, { recursive: true, force: true });
  }
});

function initFleetTestRepo(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const repo = join(dir, 'repo');
  mkdirSync(repo, { recursive: true });
  assert.equal(spawnSync('git', ['init'], { cwd: repo }).status, 0);
  assert.equal(spawnSync('git', ['config', 'user.email', 'fleet@example.com'], { cwd: repo }).status, 0);
  assert.equal(spawnSync('git', ['config', 'user.name', 'Fleet Test'], { cwd: repo }).status, 0);
  writeFileSync(join(repo, 'existing.txt'), 'before\n');
  assert.equal(spawnSync('git', ['add', 'existing.txt'], { cwd: repo }).status, 0);
  assert.equal(spawnSync('git', ['commit', '-m', 'initial'], { cwd: repo }).status, 0);
  return { dir, repo };
}


test('worktree fleet spawns isolated verified runs redacts secrets patches and force-removes safely', { timeout: 15_000 }, async () => {
  const { dir, repo } = initFleetTestRepo('devinpp-fleet-run-');
  const priorFleetDir = process.env.DEVINPP_FLEET_DIR;
  const priorWorktrees = process.env.DEVINPP_WORKTREES_DIR;
  process.env.DEVINPP_FLEET_DIR = join(dir, 'fleet-state');
  process.env.DEVINPP_WORKTREES_DIR = join(dir, 'worktrees');
  try {
    assert.equal(fleetDir(), join(dir, 'fleet-state'));
    assert.equal(fleetWorktreesRoot(), join(dir, 'worktrees'));
    const resolved = resolveGitRepoRoot(repo, 'HEAD');
    assert.equal(resolved.repoRoot, realpathSync(repo));
    assert.match(resolved.baseSha, /^[a-f0-9]{40}$/);
    assert.throws(() => resolveGitRepoRoot(dir), (error: any) => error?.statusCode === 400);

    const events: string[] = [];
    let executorCwd = '';
    const fleet = new WorktreeFleet({
      turnExecutor: async ({ cwd, prompt, modelId, runId }) => {
        executorCwd = cwd;
        assert.equal(prompt, 'implement the feature');
        assert.equal(modelId, 'model-a');
        assert.match(runId, /^flt_/);
        writeFileSync(join(cwd, 'existing.txt'), 'after\n');
        writeFileSync(join(cwd, 'new-file.ts'), 'export const fleet = true;\n');
        return { turnId: 'turn-fleet', sessionId: 'session-fleet', status: 'completed', lastSnippet: 'implemented in isolation' };
      },
      onChange: (run) => events.push(`${run.id}:${run.status}`),
    });
    const run = await fleet.spawn({
      repoPath: repo,
      name: 'My Feature!',
      baseRef: 'HEAD',
      modelId: 'model-a',
      prompt: 'implement the feature',
      verifyCommand: 'test -f new-file.ts && grep -q after existing.txt',
      wait: true,
    });
    assert.equal(run.status, 'completed');
    assert.match(run.id, /^flt_[a-f0-9]{20}$/);
    assert.match(run.branch, /^devinpp\/my-feature-[a-f0-9]{6}$/);
    assert.equal(executorCwd, run.worktreePath);
    assert.notEqual(run.worktreePath, repo);
    assert.equal(existsSync(run.worktreePath), true);
    assert.equal(readFileSync(join(repo, 'existing.txt'), 'utf8'), 'before\n');
    assert.equal(existsSync(join(repo, 'new-file.ts')), false);
    assert.equal(readFileSync(join(run.worktreePath, 'existing.txt'), 'utf8'), 'after\n');
    assert.equal(run.turnId, 'turn-fleet');
    assert.equal(run.sessionId, 'session-fleet');
    assert.equal(run.lastSnippet, 'implemented in isolation');
    assert.equal(run.verify?.ok, true);
    assert.equal(run.verify?.exitCode, 0);
    assert.equal(run.error, null);
    assert.equal(run.diff.filesChanged, 2);
    assert.equal(run.diff.insertions, 1);
    assert.equal(run.diff.deletions, 1);
    assert.equal(run.diff.dirtyFiles.includes('existing.txt'), true);
    assert.equal(run.diff.dirtyFiles.includes('new-file.ts'), true);
    assert.match(run.diff.diffStat ?? '', /existing\.txt/);
    assert.equal(events.filter((item) => item === `${run.id}:running`).length >= 1, true);
    assert.equal(events.includes(`${run.id}:verifying`), true);
    assert.equal(events.at(-1), `${run.id}:completed`);

    const inspected = inspectWorktreeDiff(run.worktreePath, run.baseSha);
    assert.deepEqual(inspected, run.diff);
    const patch = fleet.patch(run.id);
    assert.match(patch, /diff --git a\/existing\.txt b\/existing\.txt/);
    assert.match(patch, /\+after/);
    assert.match(patch, /--- Untracked files ---\nnew-file\.ts/);
    assert.equal(patch, readWorktreePatch(run.worktreePath, run.baseSha));
    assert.deepEqual(fleet.refresh(run.id)?.diff, run.diff);

    const directFailure = runWorktreeVerify(run.worktreePath, 'printf "%s\n" "api_key=sk_live_123" "--token ghp_abc"; exit 2');
    assert.equal(directFailure.ok, false);
    assert.equal(directFailure.exitCode, 2);
    assert.equal(directFailure.outputTail?.includes('sk_live_123'), false);
    assert.equal(directFailure.outputTail?.includes('ghp_abc'), false);
    assert.match(directFailure.outputTail ?? '', /\[redacted\]/);
    const reverified = fleet.verify(run.id, 'printf "%s\n" "api_key=sk_live_123" "--token ghp_abc"; exit 2');
    assert.equal(reverified.status, 'completed');
    assert.equal(reverified.verify?.ok, false);
    assert.equal(reverified.verify?.exitCode, 2);
    assert.equal(reverified.verify?.outputTail?.includes('sk_live_123'), false);
    assert.equal(reverified.verify?.outputTail?.includes('ghp_abc'), false);

    const recovered = new WorktreeFleet();
    assert.equal(recovered.get(run.id)?.id, run.id);
    assert.equal(fleet.get('../bad') as FleetRun | null, null);
    assert.throws(() => fleet.remove(run.id), (error: any) => error?.statusCode === 409 && /pass force=true/.test(error.message));
    assert.equal(spawnSync('git', ['add', 'existing.txt', 'new-file.ts'], { cwd: run.worktreePath }).status, 0);
    assert.equal(spawnSync('git', ['commit', '-m', 'fleet change'], { cwd: run.worktreePath }).status, 0);
    assert.equal(spawnSync('git', ['status', '--porcelain=v1'], { cwd: run.worktreePath, encoding: 'utf8' }).stdout.trim(), '');
    assert.throws(() => fleet.remove(run.id), (error: any) => error?.statusCode === 409 && /pass force=true/.test(error.message));
    await assert.rejects(fleet.spawn({ repoPath: repo, prompt: '   ' }), (error: any) => error?.statusCode === 400);
    const removed = fleet.remove(run.id, { force: true, deleteBranch: true });
    assert.equal(removed.status, 'removed');
    assert.equal(existsSync(run.worktreePath), false);
    assert.equal(spawnSync('git', ['branch', '--list', run.branch], { cwd: repo, encoding: 'utf8' }).stdout.trim(), '');
    assert.equal(fleet.list().some((item) => item.id === run.id), false);
    assert.equal(fleet.list({ includeRemoved: true }).find((item) => item.id === run.id)?.status, 'removed');
  } finally {
    if (priorFleetDir == null) delete process.env.DEVINPP_FLEET_DIR;
    else process.env.DEVINPP_FLEET_DIR = priorFleetDir;
    if (priorWorktrees == null) delete process.env.DEVINPP_WORKTREES_DIR;
    else process.env.DEVINPP_WORKTREES_DIR = priorWorktrees;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('worktree arena spawns concurrent model contenders from identical base sha with independent verification', { timeout: 15_000 }, async () => {
  const { dir, repo } = initFleetTestRepo('devinpp-fleet-arena-');
  const priorFleetDir = process.env.DEVINPP_FLEET_DIR;
  const priorWorktrees = process.env.DEVINPP_WORKTREES_DIR;
  process.env.DEVINPP_FLEET_DIR = join(dir, 'fleet-state');
  process.env.DEVINPP_WORKTREES_DIR = join(dir, 'worktrees');
  try {
    let active = 0;
    let maxActive = 0;
    const fleet = new WorktreeFleet({
      turnExecutor: async ({ cwd, modelId }) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 35));
        writeFileSync(join(cwd, 'contender.txt'), `winner ${modelId}\n`);
        writeFileSync(join(cwd, 'existing.txt'), `solution ${modelId}\n`);
        active -= 1;
        return { status: 'completed', turnId: `turn-${modelId}`, sessionId: `session-${modelId}`, lastSnippet: `${modelId} finished` };
      },
    });
    const baseSha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
    const arena = await fleet.spawnArena({
      repoPath: repo,
      name: 'Bakeoff',
      baseRef: 'HEAD',
      models: ['model-a', 'model-b', 'model-a', ' '],
      prompt: 'solve the same task',
      verifyCommand: 'grep -q winner contender.txt',
      wait: true,
    });
    assert.match(arena.groupId, /^arena_[a-f0-9]{12}$/);
    assert.equal(arena.runs.length, 2);
    assert.equal(maxActive, 2);
    const [first, second] = arena.runs;
    assert.equal(first.groupId, arena.groupId);
    assert.equal(second.groupId, arena.groupId);
    assert.equal(first.baseSha, baseSha);
    assert.equal(second.baseSha, baseSha);
    assert.notEqual(first.worktreePath, second.worktreePath);
    assert.notEqual(first.branch, second.branch);
    assert.deepEqual(arena.runs.map((run) => run.status), ['completed', 'completed']);
    assert.deepEqual(arena.runs.map((run) => run.verify?.ok), [true, true]);
    for (const run of arena.runs) {
      assert.equal(readFileSync(join(run.worktreePath, 'contender.txt'), 'utf8'), `winner ${run.modelId}\n`);
      assert.equal(existsSync(join(repo, 'contender.txt')), false);
      assert.equal(run.diff.filesChanged, 2);
      assert.match(run.name, /^Bakeoff-model-/);
    }
    const firstModel = first.modelId;
    const other = second.modelId === firstModel ? first : second;
    assert.notEqual(other.modelId, firstModel);
    assert.equal(fleet.list({ groupId: arena.groupId }).length, 2);
    assert.deepEqual(fleet.list({ groupId: arena.groupId }).map((run) => run.id).sort(), arena.runs.map((run) => run.id).sort());
    assert.notEqual(fleet.patch(first.id), fleet.patch(second.id));

    await assert.rejects(fleet.spawnArena({ repoPath: repo, models: ['only'], prompt: 'x' }), (error: any) => error?.statusCode === 400);
    await assert.rejects(fleet.spawnArena({ repoPath: repo, models: ['a', 'b', 'c', 'd', 'e'], prompt: 'x' }), (error: any) => error?.statusCode === 400);
  } finally {
    if (priorFleetDir == null) delete process.env.DEVINPP_FLEET_DIR;
    else process.env.DEVINPP_FLEET_DIR = priorFleetDir;
    if (priorWorktrees == null) delete process.env.DEVINPP_WORKTREES_DIR;
    else process.env.DEVINPP_WORKTREES_DIR = priorWorktrees;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('worktree arena rolls back prepared worktrees when batch creation fails', { timeout: 15_000 }, async () => {
  const { dir, repo } = initFleetTestRepo('devinpp-fleet-arena-rollback-');
  const priorFleetDir = process.env.DEVINPP_FLEET_DIR;
  const priorWorktrees = process.env.DEVINPP_WORKTREES_DIR;
  const priorPath = process.env.PATH;
  process.env.DEVINPP_FLEET_DIR = join(dir, 'fleet-state');
  process.env.DEVINPP_WORKTREES_DIR = join(dir, 'worktrees');
  const shQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
  try {
    const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
    assert.notEqual(realGit, '');
    const bin = join(dir, 'bin');
    const countPath = join(dir, 'worktree-add-count');
    mkdirSync(bin, { recursive: true });
    const wrapper = join(bin, 'git');
    writeFileSync(wrapper, `#!/bin/sh
if [ "$1" = "worktree" ] && [ "$2" = "add" ]; then
  count=0
  if [ -f ${shQuote(countPath)} ]; then count=$(cat ${shQuote(countPath)}); fi
  count=$((count + 1))
  printf '%s' "$count" > ${shQuote(countPath)}
  if [ "$count" -ge 2 ]; then
    echo 'forced second worktree add failure' >&2
    exit 23
  fi
fi
exec ${shQuote(realGit)} "$@"
`);
    chmodSync(wrapper, 0o755);
    process.env.PATH = `${bin}:${priorPath ?? ''}`;

    const fleet = new WorktreeFleet({ turnExecutor: async () => ({ status: 'completed' }) });
    await assert.rejects(
      fleet.spawnArena({ repoPath: repo, models: ['model-a', 'model-b', 'model-c'], prompt: 'solve the same task', wait: true }),
      (error: any) => error?.statusCode === 400 && /forced second worktree add failure/.test(error.message),
    );
    const worktreeList = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo, encoding: 'utf8' }).stdout;
    assert.equal((worktreeList.match(/^worktree /gm) ?? []).length, 1, worktreeList);
    assert.equal(spawnSync('git', ['branch', '--list', 'devinpp/*'], { cwd: repo, encoding: 'utf8' }).stdout.trim(), '');
    assert.deepEqual(readdirSync(join(dir, 'worktrees')), []);
    assert.deepEqual(fleet.list(), []);
  } finally {
    if (priorPath == null) delete process.env.PATH;
    else process.env.PATH = priorPath;
    if (priorFleetDir == null) delete process.env.DEVINPP_FLEET_DIR;
    else process.env.DEVINPP_FLEET_DIR = priorFleetDir;
    if (priorWorktrees == null) delete process.env.DEVINPP_WORKTREES_DIR;
    else process.env.DEVINPP_WORKTREES_DIR = priorWorktrees;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('desktop process diagnostics classify Devin roles memory pressure and CPU spin from synthetic ps output', () => {
  const psOutput = [
    ' 101 1 1200000 91.5 02:00:00 /Users/test/.local/share/devin/cli/_versions/3000.17.16/bin/devin acp --session abc',
    ' 102 1 2700000 8.0 02:00:00 /Users/test/.local/share/devin/cli/_versions/3000.17.16/bin/devin acp --agent-type summarizer',
    ' 103 1 300000 4.0 02:00:00 /Users/test/.local/share/devin/cli/_versions/3000.17.16/bin/devin acp --agent-type codemap',
    ' 104 1 1700000 3.0 02:00:00 /Applications/Devin.app/Contents/Frameworks/Devin Helper --type=renderer',
    ' 105 1 500000 2.0 02:00:00 /Applications/Devin.app/Contents/MacOS/Devin',
    ' 106 1 200000 1.0 02:00:00 /Applications/Devin.app/Contents/Frameworks/Devin Helper --type=gpu-process',
    ' 107 1 100000 1.0 02:00:00 /usr/local/bin/devin cloud-status',
    ' 108 1 900000 99.0 02:00:00 node /Users/test/devin++/src/cli.ts serve',
    ' 109 1 1000 0.0 02:00:00 grep devin',
    '',
  ].join('\n');
  const report: ProcessHealthReport = auditDevinProcesses({ psOutput });
  const byPid = new Map<number, DevinProcessEntry>(report.processes.map((process) => [process.pid, process]));
  assert.equal(report.processes.length, 7);
  assert.equal(byPid.get(101)?.role, 'acp');
  assert.equal(byPid.get(102)?.role, 'summarizer');
  assert.equal(byPid.get(103)?.role, 'codemap');
  assert.equal(byPid.get(104)?.role, 'renderer');
  assert.equal(byPid.get(105)?.role, 'desktop_main');
  assert.equal(byPid.get(106)?.role, 'helper');
  assert.equal(byPid.get(107)?.role, 'cli');
  assert.equal(byPid.has(108), false);
  assert.equal(byPid.has(109), false);
  assert.equal(report.acpRssBytes, (1_200_000 + 2_700_000 + 300_000) * 1024);
  assert.equal(report.rendererRssBytes, 1_700_000 * 1024);
  assert.equal(report.totalRssBytes, (1_200_000 + 2_700_000 + 300_000 + 1_700_000 + 500_000 + 200_000 + 100_000) * 1024);
  assert.equal(report.alerts.filter((alert) => alert.code === 'acp_memory_high' && alert.pid === 101 && alert.severity === 'warn').length, 1);
  assert.equal(report.alerts.filter((alert) => alert.code === 'acp_memory_high' && alert.pid === 102 && alert.severity === 'critical').length, 1);
  assert.equal(report.alerts.filter((alert) => alert.code === 'renderer_memory_high' && alert.pid === 104).length, 1);
  assert.deepEqual(report.alerts.filter((alert) => alert.code === 'cpu_spin').map((alert) => alert.pid), [101]);
});

test('desktop skills audit reports broken links duplicates and frontmatter while cleanup removes only dangling symlinks', () => {
  const home = mkdtempSync(join(tmpdir(), 'devinpp-skills-audit-'));
  try {
    const devinDir = join(home, '.config', 'devin', 'skills');
    const codexDir = join(home, '.codex', 'skills');
    const target = join(home, 'real-skill-target');
    for (const dir of [devinDir, codexDir, target]) mkdirSync(dir, { recursive: true });
    const validSkill = '---\nname: validone\ndescription: test\n---\n';
    mkdirSync(join(devinDir, 'validone'));
    writeFileSync(join(devinDir, 'validone', 'SKILL.md'), validSkill);
    writeFileSync(join(target, 'SKILL.md'), validSkill);
    symlinkSync(target, join(devinDir, 'workinglink'), 'dir');
    symlinkSync(join(home, 'missing-target'), join(devinDir, 'brokenlink'), 'dir');
    mkdirSync(join(devinDir, 'nofile'));
    mkdirSync(join(devinDir, 'badfm'));
    writeFileSync(join(devinDir, 'badfm', 'SKILL.md'), 'no frontmatter\n');
    writeFileSync(join(devinDir, 'plain-file.txt'), 'not a skill');
    mkdirSync(join(codexDir, 'validone'));
    writeFileSync(join(codexDir, 'validone', 'SKILL.md'), validSkill);
    mkdirSync(join(codexDir, 'another'));
    writeFileSync(join(codexDir, 'another', 'SKILL.md'), validSkill);

    const report: SkillsHealthReport = auditDevinSkills({ homeDir: home, providers: ['devin', 'codex'] });
    const devin = report.providers.find((provider): provider is SkillProviderHealth => provider.provider === 'devin');
    const codex = report.providers.find((provider): provider is SkillProviderHealth => provider.provider === 'codex');
    assert.equal(devin?.exists, true);
    assert.equal(devin?.validSkills, 2);
    assert.equal(codex?.validSkills, 2);
    assert.equal(report.totalValid, 4);
    assert.equal(report.totalBrokenSymlinks, 1);
    assert.deepEqual(devin?.brokenSymlinks.map((entry) => entry.name), ['brokenlink']);
    assert.equal(devin?.brokenSymlinks[0]?.target, join(home, 'missing-target'));
    assert.deepEqual(devin?.missingSkillMd, ['nofile']);
    assert.deepEqual(devin?.badFrontmatter, ['badfm']);
    assert.deepEqual(report.duplicateNames, [{ name: 'validone', providers: ['codex', 'devin'] }]);

    const brokenPath = join(devinDir, 'brokenlink');
    const dry: SkillCleanupResult = cleanBrokenSkillSymlinks({ homeDir: home, providers: ['devin'] });
    assert.equal(dry.dryRun, true);
    assert.equal(lstatSync(brokenPath).isSymbolicLink(), true);
    assert.deepEqual(dry.skipped, []);

    const actual: SkillCleanupResult = cleanBrokenSkillSymlinks({ homeDir: home, providers: ['devin'], dryRun: false });
    assert.equal(actual.dryRun, false);
    assert.deepEqual(actual.removed, [brokenPath]);
    assert.deepEqual(actual.skipped, []);
    assert.throws(() => lstatSync(brokenPath), /ENOENT/);
    assert.equal(lstatSync(join(devinDir, 'workinglink')).isSymbolicLink(), true);
    assert.equal(existsSync(join(devinDir, 'validone', 'SKILL.md')), true);
    assert.equal(existsSync(join(devinDir, 'nofile')), true);
    assert.equal(existsSync(join(devinDir, 'badfm', 'SKILL.md')), true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('desktop log forensics counts real CLI failure signatures bounds scans and redacts incidents', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-log-forensics-'));
  const share = join(dir, 'share');
  const logDir = join(share, 'cli', 'logs');
  const home = join(dir, 'home');
  mkdirSync(logDir, { recursive: true });
  mkdirSync(home, { recursive: true });
  try {
    const rawGithub = 'ghp_abcdefghijklmnop';
    const rawAnthropic = 'sk-ant-abcdefghijklmnop';
    writeFileSync(join(logDir, 'newest.log'), [
      '2026-12-18T10:00:01Z  INFO chisel_agent::compaction: summary_shape="empty" api_key=' + rawAnthropic,
      '2026-12-18T10:00:02Z  WARN chisel_agent::message_chain: MessageChain tree duplication: system prefix changed messages_to_copy=123',
      '2026-12-18T10:00:03Z ERROR chisel_agent::inference: Reached free model rate limit token ' + rawGithub,
      '2026-12-18T10:00:04Z  INFO chisel_agent::skills_loading: skills discovery: cwd=/tmp errors=88 loaded=10',
      '2026-12-18T10:00:05Z ERROR chisel_agent::backend: HTTP 502 backend unavailable',
      '2026-12-18T10:00:06Z ERROR chisel_agent::tools: Tool validation failed for exec',
      '2026-12-18T10:00:07Z  WARN chisel_agent::todos: Detected 4 dropped pending todo items',
      '',
    ].join('\n'));
    writeFileSync(join(logDir, 'older.log'), [
      '2026-12-18T09:00:01Z ERROR chisel_agent::inference: Exhausted inference retries',
      '2026-12-18T09:00:02Z ERROR chisel_agent::backend: Backend stream creation failed',
      '',
    ].join('\n'));
    const now = Date.now();
    utimesSync(join(logDir, 'older.log'), new Date(now - 10_000), new Date(now - 10_000));
    utimesSync(join(logDir, 'newest.log'), new Date(now), new Date(now));
    symlinkSync(join(logDir, 'newest.log'), join(logDir, 'linked.log'));

    const report: LogForensicsReport = auditDevinLogs({ logDir, maxFiles: 5, maxBytesPerFile: 4096 });
    assert.equal(report.filesScanned, 2);
    assert.equal(report.emptyCompactions, 1);
    assert.equal(report.prefixDuplications, 1);
    assert.equal(report.maxMessagesCopied, 123);
    assert.equal(report.rateLimitAborts, 2);
    assert.equal(report.skillsLoadErrorEvents, 1);
    assert.equal(report.maxSkillsLoadErrors, 88);
    assert.equal(report.disconnectRetries, 2);
    assert.equal(report.toolJsonErrors, 1);
    assert.equal(report.droppedTodos, 4);
    assert.equal(report.recentIncidents.length, 9);
    assert.equal(report.recentIncidents[0]?.kind, 'dropped_todos');
    writeFileSync(join(logDir, 'clipped.log'), `2026-12-18T10:10:00Z INFO summary_shape="empty"\n${'filler\n'.repeat(800)}2026-12-18T10:20:00Z ERROR HTTP 502 tail visible\n`);
    utimesSync(join(logDir, 'clipped.log'), new Date(now + 10_000), new Date(now + 10_000));
    const bounded: LogForensicsReport = auditDevinLogs({ logDir, maxFiles: 1, maxBytesPerFile: 256 });
    assert.equal(bounded.filesScanned, 1);
    assert.equal(bounded.emptyCompactions, 0);
    assert.equal(bounded.disconnectRetries, 1);
    const serialized = JSON.stringify(report);
    assert.equal(serialized.includes(rawGithub), false);
    assert.equal(serialized.includes(rawAnthropic), false);

    const bundle = auditDesktopHealth({ homeDir: home, shareDir: share, psOutput: '' });
    assert.equal(bundle.secrets, null);
    assert.equal(bundle.logs.emptyCompactions, 2);
    assert.equal(bundle.processes.processes.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sessions db secret audit aggregates credential shapes without exposing raw secret values', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-secret-audit-'));
  const dbPath = join(dir, 'sessions.db');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT); CREATE TABLE message_nodes (row_id INTEGER PRIMARY KEY, session_id TEXT, node_id INTEGER, chat_message TEXT, created_at INTEGER, metadata TEXT);');
    db.prepare('INSERT INTO sessions (id, title) VALUES (?, ?)').run('secret-session', 'Secret Session');
    db.prepare('INSERT INTO sessions (id, title) VALUES (?, ?)').run('other-session', 'Other Session');
    const github = 'ghp_abcdefghijklmnopqrstuvwxyz';
    const anthropic = 'sk-ant-abcdefghijklmnop';
    const privateKey = '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----';
    const insert = db.prepare('INSERT INTO message_nodes (session_id, node_id, chat_message, created_at) VALUES (?, ?, ?, ?)');
    insert.run('secret-session', 1, JSON.stringify({ role: 'user', content: `use ${github} carefully` }), 1);
    insert.run('secret-session', 2, JSON.stringify({ role: 'assistant', content: `echo ${anthropic}` }), 2);
    insert.run('other-session', 1, JSON.stringify({ role: 'user', content: privateKey }), 3);
    insert.run('other-session', 2, JSON.stringify({ role: 'user', content: 'short ghp_abc and sk-ant-123 are not credential-shaped' }), 4);
    db.close();

    const report: SecretAuditReport = auditSessionSecrets({ dbPath });
    assert.equal(report.dbPath, dbPath);
    assert.equal(report.totalMatchedNodes, 3);
    assert.equal(report.affectedSessions, 2);
    const githubMatch: SecretExposureMatch | undefined = report.matches.find((match) => match.pattern === 'github_pat');
    const anthropicMatch: SecretExposureMatch | undefined = report.matches.find((match) => match.pattern === 'anthropic_key');
    const privateKeyMatch: SecretExposureMatch | undefined = report.matches.find((match) => match.pattern === 'private_key');
    assert.equal(githubMatch?.nodeCount, 1);
    assert.deepEqual(githubMatch?.sessions, [{ sessionId: 'secret-session', title: 'Secret Session', nodeCount: 1 }]);
    assert.equal(anthropicMatch?.nodeCount, 1);
    assert.deepEqual(privateKeyMatch?.sessions, [{ sessionId: 'other-session', title: 'Other Session', nodeCount: 1 }]);
    const serialized = JSON.stringify(report);
    for (const secret of [github, anthropic, privateKey]) assert.equal(serialized.includes(secret), false, secret.slice(0, 12));

    const cached = auditSessionSecrets({ dbPath });
    assert.deepEqual(cached, report);
    const reopen = new DatabaseSync(dbPath);
    reopen.prepare('INSERT INTO message_nodes (session_id, node_id, chat_message, created_at) VALUES (?, ?, ?, ?)').run('secret-session', 3, JSON.stringify({ role: 'assistant', content: `repeat ${github}` }), 5);
    reopen.close();
    const stamped = new Date(Date.now() + 2000);
    utimesSync(dbPath, stamped, stamped);
    const updated = auditSessionSecrets({ dbPath });
    assert.equal(updated.totalMatchedNodes, 4);
    assert.equal(updated.matches.find((match) => match.pattern === 'github_pat')?.nodeCount, 2);
  } finally {
    try { db.close(); } catch {
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('secrets-audit CLI surfaces affected session ids without titles or raw secrets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-secrets-cli-'));
  const share = join(dir, 'share');
  const cliDir = join(share, 'cli');
  mkdirSync(cliDir, { recursive: true });
  const dbPath = join(cliDir, 'sessions.db');
  const secret = `ghp_${'a'.repeat(10)}`;
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT); CREATE TABLE message_nodes (row_id INTEGER PRIMARY KEY, session_id TEXT, node_id INTEGER, chat_message TEXT);');
    db.prepare('INSERT INTO sessions (id, title) VALUES (?, ?)').run('secret-session', 'Sensitive Session Title');
    db.prepare('INSERT INTO message_nodes (session_id, node_id, chat_message) VALUES (?, ?, ?)').run('secret-session', 1, `use ${secret}`);
    db.close();

    const env = { ...process.env, DEVINPP_DEVIN_SHARE_DIR: share };
    const jsonRun = spawnSync(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'secrets-audit', '--json'], { encoding: 'utf8', env });
    assert.equal(jsonRun.status, 0, jsonRun.stderr);
    const parsed = JSON.parse(jsonRun.stdout) as any;
    const github = parsed.matches.find((match: any) => match.pattern === 'github_pat');
    assert.deepEqual(github?.affectedSessionIds, ['secret-session']);
    assert.equal('sessions' in github, false);
    assert.equal(jsonRun.stdout.includes(secret), false);
    assert.equal(jsonRun.stdout.includes('Sensitive Session Title'), false);

    const humanRun = spawnSync(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'secrets-audit'], { encoding: 'utf8', env });
    assert.equal(humanRun.status, 0, humanRun.stderr);
    assert.match(humanRun.stdout, /github_pat\tnodes=1\tsessions=1\tsecret-session/);
    assert.equal(humanRun.stdout.includes(secret), false);
    assert.equal(humanRun.stdout.includes('Sensitive Session Title'), false);
  } finally {
    try { db.close(); } catch {
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

function createHygieneFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-hygiene-'));
  const share = join(dir, 'share');
  const cli = join(share, 'cli');
  const logs = join(cli, 'logs');
  const locks = join(cli, 'session_locks');
  const summaries = join(cli, 'summaries');
  const versions = join(cli, '_versions');
  const memory = join(share, 'memory');
  const parent = join(share, 'parent_summaries');
  for (const path of [logs, locks, summaries, versions, memory, parent]) mkdirSync(path, { recursive: true });
  const dbPath = join(cli, 'sessions.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE sessions (id TEXT PRIMARY KEY, working_directory TEXT, title TEXT, created_at INTEGER, last_activity_at INTEGER);
    CREATE TABLE message_nodes (row_id INTEGER PRIMARY KEY, session_id TEXT, node_id INTEGER, chat_message TEXT, created_at INTEGER);
  `);
  const insertSession = db.prepare('INSERT INTO sessions (id, working_directory, title, created_at, last_activity_at) VALUES (?, ?, ?, ?, ?)');
  const insertMessage = db.prepare('INSERT INTO message_nodes (session_id, node_id, chat_message, created_at) VALUES (?, ?, ?, ?)');
  insertSession.run('big-session', '/tmp/big', 'Big Session', 1000, 2000);
  insertSession.run('small-session', '/tmp/small', 'Small Session', 1100, 1900);
  insertMessage.run('big-session', 1, 'x'.repeat(400), 1000);
  insertMessage.run('big-session', 2, 'y'.repeat(200), 1001);
  insertMessage.run('small-session', 1, 'z'.repeat(100), 1000);
  return { dir, share, cli, logs, locks, summaries, versions, memory, parent, dbPath, db };
}

function footprintForTest(path: string): number {
  const stat = statSync(path, { throwIfNoEntry: false } as any);
  if (!stat) return 0;
  return stat.size;
}

test('storage audit inspects sqlite wal locks logs versions and memory vaults with exact accounting', () => {
  const fixture = createHygieneFixture();
  const nowMs = Date.now();
  try {
    writeFileSync(join(fixture.locks, 'big-session.lock'), '123\n');
    writeFileSync(join(fixture.locks, 'dead-session.lock'), '999\n');
    writeFileSync(join(fixture.logs, 'fresh.log'), 'fresh-log');
    writeFileSync(join(fixture.logs, 'old.log'), 'old-log-content');
    utimesSync(join(fixture.logs, 'fresh.log'), new Date(nowMs - 1000), new Date(nowMs - 1000));
    utimesSync(join(fixture.logs, 'old.log'), new Date(nowMs - 30 * 86_400_000), new Date(nowMs - 30 * 86_400_000));
    writeFileSync(join(fixture.summaries, 'sum.json'), 'summary');
    mkdirSync(join(fixture.versions, 'v1'), { recursive: true });
    writeFileSync(join(fixture.versions, 'v1', 'payload.bin'), 'version-payload');
    writeFileSync(join(fixture.memory, 'note.md'), '# Memory\nremember this');
    writeFileSync(join(fixture.parent, 'parent.md'), '# Parent\nsummary');

    const report = auditDevinStorage({ shareDir: fixture.share, nowMs, logRetentionDays: 14, isPidAlive: (pid) => pid === 123 });
    assert.equal(report.rootDir, fixture.share);
    assert.equal(report.sqlite.dbBytes, statSync(fixture.dbPath).size);
    assert.equal(report.sqlite.walBytes, footprintForTest(`${fixture.dbPath}-wal`));
    assert.equal(report.sqlite.shmBytes, footprintForTest(`${fixture.dbPath}-shm`));
    assert.equal(typeof report.sqlite.pageSize, 'number');
    assert.equal(typeof report.sqlite.pageCount, 'number');
    assert.equal(typeof report.sqlite.freelistCount, 'number');
    assert.equal(report.sqlite.freelistBytes, (report.sqlite.pageSize ?? 0) * (report.sqlite.freelistCount ?? 0));
    assert.equal(report.totalBytes > 0, true);

    assert.equal(report.staleLocks.length, 2);
    assert.equal(report.staleLocks[0].sessionId, 'big-session');
    assert.equal(report.staleLocks[0].alive, true);
    assert.equal(report.staleLocks[1].sessionId, 'dead-session');
    assert.equal(report.staleLocks[1].alive, false);
    assert.deepEqual(report.oldLogFiles, { count: 1, bytes: 'old-log-content'.length, olderThanDays: 14 });
    assert.equal(report.reclaimableBytes, '999\n'.length + 'old-log-content'.length);

    const buckets = new Map(report.buckets.map((bucket) => [bucket.name, bucket]));
    assert.equal(buckets.get('logs')?.bytes, 'fresh-log'.length + 'old-log-content'.length);
    assert.equal(buckets.get('logs')?.reclaimableBytes, 'old-log-content'.length);
    assert.equal(buckets.get('session_locks')?.reclaimableBytes, '999\n'.length);
    assert.equal(buckets.get('_versions')?.reclaimableBytes, 0);
    assert.equal(buckets.get('memory')?.bytes, '# Memory\nremember this'.length);
    assert.deepEqual(report.versions, [{ name: 'v1', bytes: 'version-payload'.length }]);

    assert.equal(report.topSessions[0].id, 'big-session');
    assert.equal(report.topSessions[0].bytes, 600);
    assert.equal(report.topSessions[0].messageCount, 2);
    assert.equal(report.topSessions[0].title, 'Big Session');
    assert.equal(report.topSessions[0].workingDirectory, '/tmp/big');
    assert.equal(report.topSessions[0].lastActivityAt, 2000);
    assert.equal(report.topSessions[0].locked, true);
    assert.equal(report.topSessions[1].id, 'small-session');
    assert.equal(report.topSessions[1].bytes, 100);
    assert.equal(report.topSessions[1].locked, false);
  } finally {
    fixture.db.close();
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test('safe cleanup defaults to dry run and removes only dead locks and aged regular logs', () => {
  const fixture = createHygieneFixture();
  const nowMs = Date.now();
  try {
    const liveLock = join(fixture.locks, 'big-session.lock');
    const deadLock = join(fixture.locks, 'dead-session.lock');
    const freshLog = join(fixture.logs, 'fresh.log');
    const oldLog = join(fixture.logs, 'old.log');
    writeFileSync(liveLock, '123\n');
    writeFileSync(deadLock, '999\n');
    writeFileSync(freshLog, 'fresh-log');
    writeFileSync(oldLog, 'old-log-content');
    utimesSync(freshLog, new Date(nowMs - 1000), new Date(nowMs - 1000));
    utimesSync(oldLog, new Date(nowMs - 30 * 86_400_000), new Date(nowMs - 30 * 86_400_000));
    writeFileSync(join(fixture.memory, 'keep.md'), 'keep me');

    const dry = cleanSafeArtifacts({ shareDir: fixture.share, nowMs, isPidAlive: (pid) => pid === 123 });
    assert.equal(dry.dryRun, true);
    assert.equal(existsSync(deadLock), true);
    assert.equal(existsSync(oldLog), true);
    assert.equal(dry.removedLocks.includes(deadLock), true);
    assert.equal(dry.removedLogs.includes(oldLog), true);
    assert.equal(dry.reclaimedBytes, '999\n'.length + 'old-log-content'.length);

    const actual = cleanSafeArtifacts({ shareDir: fixture.share, nowMs, dryRun: false, isPidAlive: (pid) => pid === 123 });
    assert.equal(actual.dryRun, false);
    assert.deepEqual(actual.removedLocks, [deadLock]);
    assert.deepEqual(actual.removedLogs, [oldLog]);
    assert.deepEqual(actual.skippedActiveLocks, ['big-session.lock']);
    assert.equal(actual.reclaimedBytes, '999\n'.length + 'old-log-content'.length);
    assert.equal(existsSync(deadLock), false);
    assert.equal(existsSync(oldLog), false);
    assert.equal(existsSync(liveLock), true);
    assert.equal(existsSync(freshLog), true);
    assert.equal(existsSync(fixture.dbPath), true);
    assert.equal(existsSync(join(fixture.memory, 'keep.md')), true);
  } finally {
    fixture.db.close();
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test('safe cleanup preserves malformed locks and accurately reports zero-byte removals', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-hygiene-zero-'));
  const share = join(dir, 'share');
  const locks = join(share, 'cli', 'session_locks');
  const logs = join(share, 'cli', 'logs');
  mkdirSync(locks, { recursive: true });
  mkdirSync(logs, { recursive: true });
  const nowMs = Date.now();
  try {
    const malformedLock = join(locks, 'malformed.lock');
    const zeroLock = join(locks, 'zero.lock');
    const zeroLog = join(logs, 'zero.log');
    writeFileSync(malformedLock, 'not-a-pid');
    writeFileSync(zeroLock, '998');
    writeFileSync(zeroLog, '');
    utimesSync(zeroLog, new Date(nowMs - 30 * 86_400_000), new Date(nowMs - 30 * 86_400_000));
    const audit = auditDevinStorage({ shareDir: share, nowMs, isPidAlive: () => false });
    assert.equal(audit.staleLocks.find((lock) => lock.sessionId === 'malformed')?.pid, null);
    assert.equal(audit.reclaimableBytes, 3);
    const result = cleanSafeArtifacts({ shareDir: share, nowMs, dryRun: false, isPidAlive: () => false });
    assert.deepEqual(result.removedLocks, [zeroLock]);
    assert.deepEqual(result.removedLogs, [zeroLog]);
    assert.equal(result.reclaimedBytes, 3);
    assert.equal(existsSync(malformedLock), true);
    assert.equal(existsSync(zeroLock), false);
    assert.equal(existsSync(zeroLog), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('memory vault lists previews reads bounded markdown and rejects traversal', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-memory-vault-'));
  const share = join(dir, 'share');
  const memory = join(share, 'memory');
  const parent = join(share, 'parent_summaries');
  mkdirSync(memory, { recursive: true });
  mkdirSync(parent, { recursive: true });
  try {
    writeFileSync(join(memory, 'alpha.md'), '# Alpha\nfirst memory line\nsecond line');
    writeFileSync(join(parent, 'beta.md'), '# Beta\nparent summary line');
    writeFileSync(join(memory, 'ignored.txt'), 'not markdown');
    utimesSync(join(memory, 'alpha.md'), new Date(2000), new Date(2000));
    utimesSync(join(parent, 'beta.md'), new Date(3000), new Date(3000));
    const entries = listMemoryVault({ shareDir: share });
    assert.equal(entries.length, 2);
    assert.equal(entries[0].name, 'beta.md');
    assert.equal(entries[0].source, 'parent_summary');
    assert.equal(entries[1].name, 'alpha.md');
    assert.equal(entries[1].source, 'memory');
    assert.equal(entries[1].preview, '# Alpha first memory line second line');
    assert.equal(entries[1].bytes, '# Alpha\nfirst memory line\nsecond line'.length);

    const read = readMemoryVaultFile('memory', 'alpha.md', { shareDir: share });
    assert.equal(read?.entry.id, 'memory:alpha.md');
    assert.equal(read?.content, '# Alpha\nfirst memory line\nsecond line');
    assert.equal(readMemoryVaultFile('memory', 'alpha.md', { shareDir: share, maxChars: 8 })?.content, '# Alpha\n');
    assert.equal(readMemoryVaultFile('parent_summary', 'beta.md', { shareDir: share })?.content, '# Beta\nparent summary line');
    for (const bad of ['../x.md', '/etc/passwd', 'a/b.md', 'x.txt', '..md', '']) {
      assert.equal(readMemoryVaultFile('memory', bad, { shareDir: share }), null, bad);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('desktop HUD exposes PED badges and quick command palette without breaking payload parsing', () => {
  assert.doesNotThrow(() => new Function('state', HUD_PAYLOAD));
  assert.match(HUD_PAYLOAD, /#devinpp-cmd-palette/);
  assert.match(HUD_PAYLOAD, /devinpp-cmd-btn/);
  assert.match(HUD_PAYLOAD, /__devinppCmdPaletteHandler/);
  assert.match(HUD_PAYLOAD, /metaKey \|\| event\.ctrlKey/);
  assert.match(HUD_PAYLOAD, /state && state\.ped/);
  assert.match(HUD_PAYLOAD, /doomLoopSessions/);
  assert.match(HUD_PAYLOAD, /cacheWarmthSec/);
  assert.match(HUD_PAYLOAD, /fleetRunning/);
  assert.match(HUD_PAYLOAD, /activeGateCount/);
  assert.match(HUD_PAYLOAD, /\/api\/review/);
  assert.match(HUD_PAYLOAD, /\/api\/session\/handoff/);
  assert.match(HUD_PAYLOAD, /\?tab=boost/);
  assert.match(HUD_PAYLOAD, /textContent = title/);
  assert.match(HUD_PAYLOAD, /Escape/);
});

test('devin share root honors test isolation override', () => {
  const prior = process.env.DEVINPP_DEVIN_SHARE_DIR;
  process.env.DEVINPP_DEVIN_SHARE_DIR = '/tmp/devinpp-share-test';
  try {
    assert.equal(devinShareRoot(), '/tmp/devinpp-share-test');
  } finally {
    if (prior == null) delete process.env.DEVINPP_DEVIN_SHARE_DIR;
    else process.env.DEVINPP_DEVIN_SHARE_DIR = prior;
  }
});

test('repo identity resolves git repositories worktrees detached heads and non-git dirs without subprocesses', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-repo-identity-'));
  try {
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    assert.deepEqual(resolveRepoIdentity(repo, { nowMs: 1_000 }), { repoName: 'repo', gitBranch: 'main', repoRoot: repo });

    writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/feature/cache-test\n');
    assert.equal(resolveRepoIdentity(repo, { nowMs: 5_000 }).gitBranch, 'main');
    assert.equal(resolveRepoIdentity(repo, { nowMs: 16_001 }).gitBranch, 'feature/cache-test');

    const worktree = join(dir, 'wt');
    const gitdir = join(dir, 'gitdirs', 'wt');
    mkdirSync(worktree, { recursive: true });
    mkdirSync(gitdir, { recursive: true });
    writeFileSync(join(worktree, '.git'), 'gitdir: ../gitdirs/wt\n');
    writeFileSync(join(gitdir, 'HEAD'), 'ref: refs/heads/worktree-branch\n');
    assert.deepEqual(resolveRepoIdentity(worktree, { nowMs: 20_000 }), { repoName: 'wt', gitBranch: 'worktree-branch', repoRoot: worktree });

    const detached = join(dir, 'detached');
    mkdirSync(join(detached, '.git'), { recursive: true });
    writeFileSync(join(detached, '.git', 'HEAD'), '0123456789abcdef0123456789abcdef01234567\n');
    assert.equal(resolveRepoIdentity(detached, { nowMs: 30_000 }).gitBranch, '0123456');

    const plain = join(dir, 'plain', 'nested');
    mkdirSync(plain, { recursive: true });
    assert.deepEqual(resolveRepoIdentity(plain, { nowMs: 40_000 }), { repoName: 'nested', gitBranch: null, repoRoot: null });
    assert.deepEqual(resolveRepoIdentity(null, { nowMs: 40_000 }), { repoName: null, gitBranch: null, repoRoot: null });
    assert.equal(resolveRepoIdentity('/', { nowMs: 40_000 }).repoName, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unread state persists as bounded atomic 0600 json and clears entries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-unread-store-'));
  const path = join(dir, 'nested', 'unread.json');
  try {
    setSessionUnread('session-a', true, path);
    assert.equal(readUnreadMap(path).sessions['session-a']?.unread, true);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    setSessionUnread('session-a', false, path);
    assert.equal(readUnreadMap(path).sessions['session-a']?.unread, false);
    clearSessionUnread('session-a', path);
    assert.equal(readUnreadMap(path).sessions['session-a'], undefined);

    for (let index = 0; index < 520; index += 1) setSessionUnread(`s${String(index).padStart(3, '0')}`, true, path);
    const bounded = readUnreadMap(path);
    assert.equal(Object.keys(bounded.sessions).length, 500);
    assert.equal(Boolean(bounded.sessions.s519), true);
    assert.equal(bounded.sessions.s000, undefined);
    writeFileSync(path, '{"sessions":{"bad id!":{"unread":true},"good":{"unread":true,"updatedAt":"2024-01-01T00:00:00.000Z"}}}');
    const normalized = readUnreadMap(path);
    assert.deepEqual(Object.keys(normalized.sessions), ['good']);
    const priorUnreadEnv = process.env.DEVINPP_UNREAD_PATH;
    process.env.DEVINPP_UNREAD_PATH = path;
    try {
      assert.equal(unreadStatePath(), path);
    } finally {
      if (priorUnreadEnv == null) delete process.env.DEVINPP_UNREAD_PATH;
      else process.env.DEVINPP_UNREAD_PATH = priorUnreadEnv;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('local session rename and delete actions use injected clients without disposing them and delete clears unread', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-session-actions-'));
  const unreadPath = join(dir, 'unread.json');
  try {
    const renameCalls: Array<[string, string]> = [];
    let disposeCount = 0;
    const renameClient = {
      renameSession: async (sessionId: string, title: string) => {
        renameCalls.push([sessionId, title]);
        return {};
      },
      dispose: () => { disposeCount += 1; },
    };
    const renamed = await renameLocalSession('session-a', '  A better title  ', { client: renameClient });
    assert.deepEqual(renamed, { ok: true, sessionId: 'session-a', title: 'A better title' });
    assert.deepEqual(renameCalls, [['session-a', 'A better title']]);
    assert.equal(disposeCount, 0);
    await assert.rejects(renameLocalSession('session-a', '   ', { client: renameClient }), /title must not be empty/);
    await assert.rejects(renameLocalSession('session-a', 'x'.repeat(161), { client: renameClient }), /at most 160/);

    setSessionUnread('session-a', true, unreadPath);
    const deleteCalls: string[] = [];
    const deleteClient = {
      deleteSession: async (sessionId: string) => {
        deleteCalls.push(sessionId);
        return {};
      },
      dispose: () => { disposeCount += 1; },
    };
    const deleted = await deleteLocalSession('session-a', { client: deleteClient, unreadPath });
    assert.deepEqual(deleted, { ok: true, sessionId: 'session-a' });
    assert.deepEqual(deleteCalls, ['session-a']);
    assert.equal(readUnreadMap(unreadPath).sessions['session-a'], undefined);
    assert.equal(disposeCount, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('plan vault lists redacted previews reads bounded files rejects traversal symlinks and intersects session references', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-plan-vault-'));
  const plansDir = join(dir, 'plans');
  const outside = join(dir, 'outside.md');
  mkdirSync(plansDir, { recursive: true });
  try {
    const github = `ghp_${'a'.repeat(36)}`;
    writeFileSync(join(plansDir, 'plan-new.md'), `# Plan with ${github}\n\nStep one\nStep two\n`);
    writeFileSync(join(plansDir, 'plan-old.md'), '# Old plan\nold body\n-----BEGIN PRIVATE KEY-----\nabc123secret');
    writeFileSync(join(plansDir, 'notes.txt'), 'not markdown');
    writeFileSync(outside, '# Outside\nsecret outside');
    symlinkSync(outside, join(plansDir, 'plan-linked.md'));
    utimesSync(join(plansDir, 'plan-new.md'), new Date(3000), new Date(3000));
    utimesSync(join(plansDir, 'plan-old.md'), new Date(2000), new Date(2000));

    assert.equal(devinPlansRoot(join(dir, 'home')), join(join(dir, 'home'), '.devin', 'plans'));
    const entries = listPlanVault({ plansDir });
    assert.deepEqual(entries.map((entry) => entry.name), ['plan-new.md', 'plan-old.md']);
    assert.equal(entries[0].title, 'Plan with [redacted]');
    assert.equal(entries[0].preview.includes(github), false);
    assert.equal(entries[0].preview, `# Plan with [redacted]\n\nStep one\nStep two\n`);
    assert.equal(entries[0].preview.length <= 240, true);
    assert.equal(entries[1].preview.includes('abc123secret'), false);
    assert.equal(entries[1].preview.includes('[redacted-private-key]'), true);

    const file = readPlanVaultFile('plan-new.md', { plansDir, maxChars: 12 });
    assert.equal(file?.content, '# Plan with ');
    assert.equal(file?.truncated, true);
    assert.equal(readPlanVaultFile('plan-new.md', { plansDir })?.truncated, false);
    for (const bad of ['../outside.md', 'nested/plan.md', 'plan-linked.md', 'notes.txt', '..md', '']) {
      assert.equal(readPlanVaultFile(bad, { plansDir }), null, bad);
    }

    const dbPath = join(dir, 'sessions.db');
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE message_nodes (node_id INTEGER PRIMARY KEY, session_id TEXT, chat_message TEXT);');
    db.prepare('INSERT INTO message_nodes (session_id, node_id, chat_message) VALUES (?, ?, ?)').run('session-a', 1, 'see /Users/example/.devin/plans/plan-new.md and ~/.devin/plans/plan-missing.md');
    db.prepare('INSERT INTO message_nodes (session_id, node_id, chat_message) VALUES (?, ?, ?)').run('session-b', 2, 'see /Users/example/.devin/plans/plan-old.md');
    db.close();
    assert.deepEqual(findSessionPlans('session-a', { dbPath, plansDir }).map((entry) => entry.name), ['plan-new.md']);
    assert.deepEqual(findSessionPlans('session-b', { dbPath, plansDir }).map((entry) => entry.name), ['plan-old.md']);
    assert.deepEqual(findSessionPlans('missing', { dbPath: join(dir, 'missing.db'), plansDir }), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('local session controls plans and broken-skills cleanup HTTP routes enforce validation and use official ACP methods', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-phase14-api-'));
  const ledgerDir = join(dir, 'ledger');
  const cliDir = join(dir, '.local', 'share', 'devin', 'cli');
  const repo = join(dir, 'repo');
  const plansDir = join(dir, '.devin', 'plans');
  const skillDir = join(dir, '.config', 'devin', 'skills');
  const unreadPath = join(dir, 'unread.json');
  const rpcLog = join(dir, 'rpc.jsonl');
  mkdirSync(ledgerDir, { recursive: true });
  mkdirSync(cliDir, { recursive: true });
  mkdirSync(join(repo, '.git'), { recursive: true });
  mkdirSync(plansDir, { recursive: true });
  mkdirSync(join(skillDir, 'valid-skill'), { recursive: true });
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/api-test\n');
  writeFileSync(join(skillDir, 'valid-skill', 'SKILL.md'), '---\nname: valid-skill\n---\n');
  symlinkSync(join(dir, 'missing-target'), join(skillDir, 'broken-skill'));
  writeFileSync(join(plansDir, 'plan-api.md'), '# API plan\n\nUse this plan.\n');
  writeFileSync(join(plansDir, 'plan-other.md'), '# Other plan\nother body\n');

  const dbPath = join(cliDir, 'sessions.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, working_directory TEXT, title TEXT, model TEXT, agent_mode TEXT, created_at INTEGER, last_activity_at INTEGER, hidden INTEGER DEFAULT 0);
           CREATE TABLE message_nodes (node_id INTEGER PRIMARY KEY, session_id TEXT, chat_message TEXT, metadata TEXT, created_at INTEGER);`);
  db.prepare('INSERT INTO sessions (id, working_directory, title, model, agent_mode, created_at, last_activity_at, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, 0)')
    .run('session-a', repo, 'Session A', 'swe-2-high', 'default', 1000, 2000);
  db.prepare('INSERT INTO message_nodes (session_id, node_id, chat_message, metadata, created_at) VALUES (?, ?, ?, ?, ?)')
    .run('session-a', 1, JSON.stringify({ role: 'assistant', content: 'wrote /Users/example/.devin/plans/plan-api.md' }), '{}', 2000);
  db.close();

  const port = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_UNREAD_PATH: unreadPath,
      DEVINPP_RESCUE_SCAN_MS: '60000',
      DEVINPP_CONTINUITY_SCAN_MS: '60000',
      DEVINPP_NOTIFY_SCAN_MS: '60000',
      DEVINPP_CACHE_KEEPALIVE_SCAN_MS: '60000',
      DEVINPP_CLOUD_OFFICIAL_SCAN_MS: '60000',
      DEVINPP_MIDDLEWARE_TICK_MS: '60000',
      DEVINPP_CDP_PORT: '19996',
      DEVINPP_NOTIFY: '0',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
      DEVINPP_FAKE_RPC_LOG: rpcLog,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const local = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}`, init);
  const postJson = (path: string, body: any) => local(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    let ready = false;
    for (let index = 0; index < 160 && !ready; index++) {
      try { ready = (await local('/api/identity', { signal: AbortSignal.timeout(300) })).ok; } catch { await new Promise((resolve) => setTimeout(resolve, 25)); }
    }
    assert.equal(ready, true, output);

    const invalidUnread = await postJson('/api/session/unread', { sessionId: 'bad id!', unread: true });
    assert.equal(invalidUnread.status, 400);
    const missingUnreadFlag = await postJson('/api/session/unread', { sessionId: 'session-a' });
    assert.equal(missingUnreadFlag.status, 400);
    const unreadResponse = await postJson('/api/session/unread', { sessionId: 'session-a', unread: true });
    assert.equal(unreadResponse.status, 200, await unreadResponse.clone().text());
    assert.deepEqual(await unreadResponse.json(), { ok: true, sessionId: 'session-a', unread: true });
    assert.equal(readUnreadMap(unreadPath).sessions['session-a']?.unread, true);

    let state: any = null;
    let localSession: any = null;
    for (let index = 0; index < 80 && !localSession; index++) {
      const stateResponse = await local('/api/state');
      assert.equal(stateResponse.status, 200);
      state = await stateResponse.json();
      localSession = state.locals.find((entry: any) => entry.id === 'session-a');
      if (!localSession) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(localSession?.unread, true, JSON.stringify(localSession));
    assert.equal(localSession?.repoName, 'repo');
    assert.equal(localSession?.gitBranch, 'api-test');
    assert.equal(localSession?.repoRoot, repo);
    assert.deepEqual(Object.keys(state.diagnosticsSummary ?? {}).sort(), ['acpRssBytes', 'alertCount', 'processCount', 'rendererRssBytes', 'topAlert', 'totalRssBytes']);
    assert.equal(Array.isArray(state.diagnosticsSummary?.processes), false);
    assert.equal(Array.isArray(state.diagnosticsSummary?.alerts), false);

    assert.equal((await postJson('/api/chain/add', { sessionId: 'session-a' })).status, 400);
    const chainResponse = await postJson('/api/chain/add', { sessionId: 'session-a', prompt: 'continue with the next bounded step' });
    assert.equal(chainResponse.status, 201, await chainResponse.clone().text());
    assert.equal((await chainResponse.json() as { item: { text: string } }).item.text, 'continue with the next bounded step');

    assert.equal((await postJson('/api/session/rename', { sessionId: 'session-a', title: '   ' })).status, 400);
    assert.equal((await postJson('/api/session/rename', { sessionId: 'session-a', title: 'x'.repeat(161) })).status, 400);
    const renameResponse = await postJson('/api/session/rename', { sessionId: 'session-a', title: ' Renamed session ' });
    assert.equal(renameResponse.status, 200, await renameResponse.clone().text());
    assert.deepEqual(await renameResponse.json(), { ok: true, sessionId: 'session-a', title: 'Renamed session' });

    assert.equal((await postJson('/api/session/delete', { sessionId: 'session-a' })).status, 400);
    assert.equal((await postJson('/api/session/delete', { sessionId: 'session-a', confirm: false })).status, 400);
    assert.equal((await postJson('/api/session/delete', { sessionId: 'session-a', confirmId: 'wrong-id' })).status, 400);

    const watcher = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000) // cli.ts watch session-a'], { stdio: 'ignore' });
    writeFileSync(join(ledgerDir, 'session-a.watch.pid'), String(watcher.pid));
    const watchedDelete = await postJson('/api/session/delete', { sessionId: 'session-a', confirm: true });
    assert.equal(watchedDelete.status, 409);
    assert.deepEqual(await watchedDelete.json(), { error: 'session is still watched or locked; stop watchers/close Desktop first' });
    watcher.kill();
    rmSync(join(ledgerDir, 'session-a.watch.pid'), { force: true });

    const syntheticDelete = await postJson('/api/session/delete', { sessionId: 'session-synthetic', confirmId: 'session-synthetic' });
    assert.equal(syntheticDelete.status, 200, await syntheticDelete.clone().text());
    assert.deepEqual(await syntheticDelete.json(), { ok: true, sessionId: 'session-synthetic', exportPath: null });

    const deleteResponse = await postJson('/api/session/delete', { sessionId: 'session-a', confirm: true });
    assert.equal(deleteResponse.status, 200, await deleteResponse.clone().text());
    const deleteBody = await deleteResponse.json() as any;
    assert.equal(deleteBody.ok, true);
    assert.equal(deleteBody.sessionId, 'session-a');
    assert.equal(typeof deleteBody.exportPath, 'string');
    assert.equal(existsSync(deleteBody.exportPath), true);
    const backup = JSON.parse(readFileSync(deleteBody.exportPath, 'utf8')) as any;
    assert.equal(backup.sessionId, 'session-a');
    assert.equal(backup.session?.id, 'session-a');
    assert.equal(readUnreadMap(unreadPath).sessions['session-a'], undefined);

    const rpcs = readFileSync(rpcLog, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    assert.deepEqual(rpcs.find((entry) => entry.method === '_cognition.ai/session/rename')?.params, { sessionId: 'session-a', title: 'Renamed session' });
    assert.deepEqual(rpcs.filter((entry) => entry.method === 'session/delete').map((entry) => entry.params), [{ sessionId: 'session-synthetic' }, { sessionId: 'session-a' }]);

    const plansResponse = await local('/api/plans');
    assert.equal(plansResponse.status, 200);
    const plansBody = await plansResponse.json() as any;
    assert.deepEqual(plansBody.plans.map((entry: any) => entry.name).sort(), ['plan-api.md', 'plan-other.md']);
    const planResponse = await local('/api/plans?name=plan-api.md');
    assert.equal(planResponse.status, 200);
    assert.equal((await planResponse.json() as any).plan.content.includes('Use this plan.'), true);
    assert.equal((await local('/api/plans?name=..%2Foutside.md')).status, 404);
    const sessionPlansResponse = await local('/api/plans?sessionId=session-a');
    assert.equal(sessionPlansResponse.status, 200);
    assert.deepEqual((await sessionPlansResponse.json() as any).plans.map((entry: any) => entry.name), ['plan-api.md']);
    assert.equal((await local('/api/plans?sessionId=bad%20id')).status, 400);

    const brokenPath = join(skillDir, 'broken-skill');
    const dryCleanup = await postJson('/api/diagnostics/clean-broken-skills', {});
    assert.equal(dryCleanup.status, 200);
    const dryBody = await dryCleanup.json() as any;
    assert.equal(dryBody.result.dryRun, true);
    assert.deepEqual(dryBody.result.removed, [brokenPath]);
    assert.equal(lstatSync(brokenPath).isSymbolicLink(), true);
    const realCleanup = await postJson('/api/diagnostics/clean-broken-skills', { dryRun: false });
    assert.equal(realCleanup.status, 200);
    const realBody = await realCleanup.json() as any;
    assert.equal(realBody.result.dryRun, false);
    assert.deepEqual(realBody.result.removed, [brokenPath]);
    assert.equal(existsSync(brokenPath), false);
    assert.equal(existsSync(join(skillDir, 'valid-skill', 'SKILL.md')), true);
  } finally {
    await killAndWait(child);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parsePsTable parses realistic macOS ps output with padded lstart and spaced commands', () => {
  const output = `    1     0  17168   0.3 Fri Dec  4 09:50:58 2026     /sbin/launchd
  501     1 512000  12.5 Thu Dec 18 21:00:00 2026     /Applications/Devin.app/Contents/MacOS/Devin --type=renderer
  502   501 204800   1.2 Thu Dec 18 21:05:00 2026     devin acp --session-id calm-cadet
  503     1   1024   0.0 Thu Dec 18 21:06:00 2026     /usr/bin/env node /Users/x/some dir with spaces/cli.ts watch abc
`;
  const entries = parsePsTable(output);
  assert.equal(entries.length, 4);
  assert.deepEqual(entries[0], { pid: 1, ppid: 0, rssBytes: 17168 * 1024, cpuPct: 0.3, lstart: 'Fri Dec  4 09:50:58 2026', command: '/sbin/launchd' });
  assert.equal(entries[1].pid, 501);
  assert.equal(entries[1].command, '/Applications/Devin.app/Contents/MacOS/Devin --type=renderer');
  assert.equal(entries[2].ppid, 501);
  assert.equal(entries[3].command, '/usr/bin/env node /Users/x/some dir with spaces/cli.ts watch abc');
});

test('process snapshot caches deduplicates and resets cleanly', async () => {
  resetProcessSnapshotCache();
  const [a, b] = await Promise.all([getProcessSnapshot(), getProcessSnapshot()]);
  assert.equal(a, b);
  assert.ok(a.entries.length > 10);
  assert.equal(a.byPid.get(1)?.pid, 1);
  const cached = await getProcessSnapshot();
  assert.equal(cached, a);
  resetProcessSnapshotCache();
  const forced = await getProcessSnapshot({ force: true });
  assert.notEqual(forced, a);
  resetProcessSnapshotCache();
});

test('recent burn metrics skips inactive sessions through last_activity_at', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-burn-skip-'));
  const dbPath = join(dir, 'sessions.db');
  const nowSec = Math.floor(Date.now() / 1000);
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, last_activity_at INTEGER)');
  db.exec('CREATE TABLE message_nodes (session_id TEXT, node_id INTEGER, created_at INTEGER, chat_message TEXT, metadata TEXT)');
  db.prepare('INSERT INTO sessions VALUES (?,?)').run('idle-session', nowSec - 86400);
  db.prepare('INSERT INTO sessions VALUES (?,?)').run('active-session', nowSec - 30);
  const insert = db.prepare('INSERT INTO message_nodes VALUES (?,?,?,?,?)');
  const message = (sessionId: string, nodeId: number, input: number) => JSON.stringify({ message_id: `${sessionId}-${nodeId}`, role: 'assistant', content: 'x', metadata: { metrics: { input_tokens: input, output_tokens: 5, cache_read_tokens: 0, cache_creation_tokens: 0 } } });
  insert.run('idle-session', 1, nowSec - 60, message('idle-session', 1, 777777), '{}');
  insert.run('active-session', 1, nowSec - 60, message('active-session', 1, 5000), '{}');
  db.close();
  const metrics = readRecentBurnMetrics(dbPath, ['idle-session', 'active-session'], nowSec);
  assert.equal(metrics.has('idle-session'), false);
  assert.equal(metrics.get('active-session')?.inputTokens, 5000);
  const unknown = readRecentBurnMetrics(dbPath, ['not-in-sessions-table'], nowSec);
  assert.equal(unknown.has('not-in-sessions-table'), false);
  rmSync(dir, { recursive: true, force: true });
});

test('official capabilities sync and async variants parse the same shape', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-fake-official-'));
  const bin = join(dir, 'devin');
  writeFileSync(bin, `#!/bin/sh
case "$1" in
  version) echo "devin 3000.17.16"; exit 0 ;;
  doctor) echo '{"ok":true,"checks":[{"check":"a","status":"pass"},{"check":"b","status":"fail"}]}'; exit 0 ;;
  daemon) echo "devin daemon is running"; exit 0 ;;
  sandbox) echo "no sandbox setup is required"; exit 0 ;;
  skills) printf '/alpha\n/beta\n'; exit 0 ;;
  plugins) echo "alpha"; exit 0 ;;
  *) exit 1 ;;
esac
`);
  chmodSync(bin, 0o755);
  const prior = process.env.DEVIN_BIN;
  process.env.DEVIN_BIN = bin;
  try {
    const syncCaps = officialCapabilities();
    assert.equal(syncCaps.version, 'devin 3000.17.16');
    assert.equal(syncCaps.doctor.ok, true);
    assert.equal(syncCaps.doctor.pass, 1);
    assert.equal(syncCaps.doctor.total, 2);
    assert.equal(syncCaps.daemon.running, true);
    assert.equal(syncCaps.sandbox.supported, true);
    const asyncCaps = await officialCapabilitiesAsync({ force: true });
    for (const key of ['version', 'doctor', 'daemon', 'sandbox', 'skills', 'plugins'] as const) {
      assert.deepEqual(asyncCaps[key], syncCaps[key], `async ${key} mismatch`);
    }
    rmSync(dir, { recursive: true, force: true });
  } finally {
    if (prior === undefined) delete process.env.DEVIN_BIN;
    else process.env.DEVIN_BIN = prior;
  }
});

test('daemon health endpoint is instant and stays responsive under concurrent heavy load', { timeout: 30_000 }, async () => {
  resetDbTaskCache();
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-health-'));
  const ledgerDir = join(dir, 'ledger');
  const cliDir = join(dir, '.local', 'share', 'devin', 'cli');
  mkdirSync(ledgerDir, { recursive: true });
  mkdirSync(cliDir, { recursive: true });
  const dbPath = join(cliDir, 'sessions.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, working_directory TEXT, title TEXT, model TEXT, created_at INTEGER, last_activity_at INTEGER, hidden INTEGER DEFAULT 0);
           CREATE TABLE message_nodes (node_id INTEGER PRIMARY KEY, session_id TEXT, chat_message TEXT, metadata TEXT, created_at INTEGER);`);
  db.prepare('INSERT INTO sessions (id, title, model, created_at, last_activity_at, hidden) VALUES (?, ?, ?, ?, ?, 0)').run('session-h', 'H', 'swe-2-high', 1000, 2000);
  db.prepare('INSERT INTO message_nodes (session_id, node_id, chat_message, metadata, created_at) VALUES (?, ?, ?, ?, ?)')
    .run('session-h', 1, JSON.stringify({ message_id: 'm1', role: 'assistant', metadata: { metrics: { input_tokens: 100, output_tokens: 5 } } }), '{}', 2000);
  db.close();
  const port = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_RESCUE_SCAN_MS: '60000',
      DEVINPP_CONTINUITY_SCAN_MS: '60000',
      DEVINPP_NOTIFY_SCAN_MS: '60000',
      DEVINPP_CACHE_KEEPALIVE_SCAN_MS: '60000',
      DEVINPP_CLOUD_OFFICIAL_SCAN_MS: '60000',
      DEVINPP_MIDDLEWARE_TICK_MS: '60000',
      DEVINPP_CDP_PORT: '19995',
      DEVINPP_NOTIFY: '0',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const local = (path: string) => fetch(`http://127.0.0.1:${port}${path}`);
  try {
    let ready = false;
    for (let index = 0; index < 160 && !ready; index++) {
      try { ready = (await local('/api/health')).ok; } catch { await new Promise((resolve) => setTimeout(resolve, 25)); }
    }
    assert.equal(ready, true, output);

    const healthStart = performance.now();
    const healthRes = await local('/api/health');
    const healthMs = performance.now() - healthStart;
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json() as any;
    assert.equal(health.ok, true);
    assert.equal(health.service, 'devinpp');
    assert.equal(health.port, Number(port));
    assert.equal(typeof health.pid, 'number');
    assert.equal(typeof health.uptimeSec, 'number');
    assert.equal(typeof health.eventLoopLagMs, 'number');
    assert.equal(typeof health.maxEventLoopLagMs, 'number');
    assert.ok(healthMs < 50, `health took ${healthMs}ms`);

    const heavy = [
      local('/api/state'),
      local('/api/state'),
      local('/api/analytics'),
      local('/api/hygiene'),
      local('/api/usage'),
    ];
    const duringStart = performance.now();
    const duringHealth = await local('/api/health');
    const duringMs = performance.now() - duringStart;
    assert.equal(duringHealth.status, 200);
    assert.ok(duringMs < 50, `health during heavy load took ${duringMs}ms`);
    const heavyResults = await Promise.all(heavy);
    for (const res of heavyResults) assert.equal(res.status, 200, output);
    const warmStart = performance.now();
    await local('/api/analytics');
    const warmMs = performance.now() - warmStart;
    assert.ok(warmMs < 500, `warm analytics took ${warmMs}ms`);
  } finally {
    await killAndWait(child);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('server close releases worker threads and timers cleanly', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-close-'));
  mkdirSync(join(dir, '.local', 'share', 'devin', 'cli'), { recursive: true });
  const port = testPort();
  const script = join(dir, 'close-test.mjs');
  writeFileSync(script, `
    const { serve } = await import(${JSON.stringify(join(process.cwd(), 'src/serve.ts'))});
    const server = serve();
    server.on('listening', async () => {
      await fetch('http://127.0.0.1:${port}/api/usage').catch(() => null);
      server.close();
      server.closeAllConnections?.();
    });
    server.on('close', () => {
      console.log('server closed');
    });
  `);
  const child = spawn(process.execPath, [script], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: join(dir, 'ledger'),
      DEVINPP_RESCUE_SCAN_MS: '60000',
      DEVINPP_CONTINUITY_SCAN_MS: '60000',
      DEVINPP_NOTIFY_SCAN_MS: '60000',
      DEVINPP_CACHE_KEEPALIVE_SCAN_MS: '60000',
      DEVINPP_CLOUD_OFFICIAL_SCAN_MS: '60000',
      DEVINPP_MIDDLEWARE_TICK_MS: '60000',
      DEVINPP_CDP_PORT: '19994',
      DEVINPP_NOTIFY: '0',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const start = Date.now();
  const exitCode = await new Promise((resolve) => {
    const timer = setTimeout(() => { child.kill(); resolve('timeout'); }, 12_000);
    child.on('exit', (code) => { clearTimeout(timer); resolve(code); });
  });
  assert.notEqual(exitCode, 'timeout', `close-test process did not exit: ${output}`);
  assert.ok(Date.now() - start < 12_000);
  rmSync(dir, { recursive: true, force: true });
});

test('SIGTERM runs ordered cleanup and exits 0 with shutdown diagnostics', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-sigterm-'));
  mkdirSync(join(dir, '.local', 'share', 'devin', 'cli'), { recursive: true });
  const port = testPort();
  const script = join(dir, 'sigterm-test.mjs');
  writeFileSync(script, `
    const { serve } = await import(${JSON.stringify(join(process.cwd(), 'src/serve.ts'))});
    const server = serve();
    server.on('listening', () => console.log('listening'));
  `);
  const child = spawn(process.execPath, [script], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: join(dir, 'ledger'),
      DEVINPP_SHUTDOWN_WATCHDOG_MS: '4000',
      DEVINPP_RESCUE_SCAN_MS: '60000',
      DEVINPP_CONTINUITY_SCAN_MS: '60000',
      DEVINPP_NOTIFY_SCAN_MS: '60000',
      DEVINPP_CACHE_KEEPALIVE_SCAN_MS: '60000',
      DEVINPP_CLOUD_OFFICIAL_SCAN_MS: '60000',
      DEVINPP_MIDDLEWARE_TICK_MS: '60000',
      DEVINPP_CDP_PORT: '19995',
      DEVINPP_NOTIFY: '0',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 10_000);
    child.stdout.on('data', function onData(chunk) {
      if (String(chunk).includes('listening')) { clearTimeout(timer); child.stdout.off('data', onData); resolve(undefined); }
    });
  });
  const exitCode = await new Promise((resolve) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve('timeout'); }, 10_000);
    child.on('exit', (code) => { clearTimeout(timer); resolve(code); });
    child.kill('SIGTERM');
  });
  assert.equal(exitCode, 0, `SIGTERM should exit 0 after cleanup: ${output}`);
  const diagPath = join(dir, 'ledger', 'diagnostics.jsonl');
  assert.ok(existsSync(diagPath), 'diagnostics log should exist');
  const events = readFileSync(diagPath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line).event);
  assert.ok(events.includes('daemon.shutdown-requested'), `expected shutdown-requested, got ${events.join(',')}`);
  assert.ok(events.includes('daemon.shutdown-complete'), `expected shutdown-complete, got ${events.join(',')}`);
  assert.ok(!events.includes('daemon.shutdown-watchdog-forced'), 'watchdog must not fire when cleanup completes');
  rmSync(dir, { recursive: true, force: true });
});

test('shutdown watchdog force-exits when a connection blocks cleanup', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-watchdog-'));
  mkdirSync(join(dir, '.local', 'share', 'devin', 'cli'), { recursive: true });
  const port = testPort();
  const script = join(dir, 'watchdog-test.mjs');
  writeFileSync(script, `
    const { serve } = await import(${JSON.stringify(join(process.cwd(), 'src/serve.ts'))});
    const server = serve();
    server.on('listening', () => console.log('listening'));
  `);
  const child = spawn(process.execPath, [script], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: join(dir, 'ledger'),
      DEVINPP_SHUTDOWN_WATCHDOG_MS: '2000',
      DEVINPP_RESCUE_SCAN_MS: '60000',
      DEVINPP_CONTINUITY_SCAN_MS: '60000',
      DEVINPP_NOTIFY_SCAN_MS: '60000',
      DEVINPP_CACHE_KEEPALIVE_SCAN_MS: '60000',
      DEVINPP_CLOUD_OFFICIAL_SCAN_MS: '60000',
      DEVINPP_MIDDLEWARE_TICK_MS: '60000',
      DEVINPP_CDP_PORT: '19996',
      DEVINPP_NOTIFY: '0',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-acp-cooldown.mjs'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 10_000);
    child.stdout.on('data', function onData(chunk) {
      if (String(chunk).includes('listening')) { clearTimeout(timer); child.stdout.off('data', onData); resolve(undefined); }
    });
  });
  // a socket holding a partial request keeps server.close() from completing
  const socket = netConnect(Number(port), '127.0.0.1');
  await new Promise((resolve) => socket.once('connect', resolve));
  socket.write('GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\n');
  const exitCode = await new Promise((resolve) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve('timeout'); }, 10_000);
    child.on('exit', (code) => { clearTimeout(timer); resolve(code); });
    child.kill('SIGTERM');
  });
  socket.destroy();
  assert.equal(exitCode, 1, `watchdog should force-exit with code 1: ${output}`);
  const events = readFileSync(join(dir, 'ledger', 'diagnostics.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line).event);
  assert.ok(events.includes('daemon.shutdown-watchdog-forced'), `expected watchdog event, got ${events.join(',')}`);
  rmSync(dir, { recursive: true, force: true });
});

test('corrupt state file is preserved and mutation proceeds from defaults', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-corrupt-'));
  const configFile = join(dir, 'config.json');
  writeFileSync(configFile, '{not valid json!!!');
  const next = updateDevinppConfig((existing) => ({ ...existing, features: { ...DEFAULT_FEATURES, hud: false } }), configFile);
  assert.equal(next.features.hud, false);
  const backups = readdirSync(dir).filter((f) => f.startsWith('config.json.corrupt-'));
  assert.equal(backups.length, 1, 'corrupt original must be preserved');
  assert.equal(readFileSync(join(dir, backups[0]), 'utf8'), '{not valid json!!!');
  // a second mutation keeps working and does not re-backup the same corrupt content
  updateDevinppConfig((existing) => ({ ...existing, other: 1 }), configFile);
  assert.equal(readdirSync(dir).filter((f) => f.startsWith('config.json.corrupt-')).length, 1);
  const final = JSON.parse(readFileSync(configFile, 'utf8'));
  assert.equal(final.features.hud, false);
  assert.equal(final.other, 1);
  rmSync(dir, { recursive: true, force: true });
});

test('wrong-shape state file is preserved and mutation proceeds from defaults', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-shape-'));
  const queueFile = join(dir, 'queue.json');
  writeFileSync(queueFile, '"definitely not an array"');
  const item = addQueueItem(queueFile, 's1', 'hello');
  assert.equal(item.sessionId, 's1');
  const backups = readdirSync(dir).filter((f) => f.startsWith('queue.json.corrupt-'));
  assert.equal(backups.length, 1);
  assert.equal(readFileSync(join(dir, backups[0]), 'utf8'), '"definitely not an array"');
  assert.equal(readQueue(queueFile).length, 1);
  rmSync(dir, { recursive: true, force: true });
});

test('unreadable state file aborts the mutation and is never overwritten', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-eperm-'));
  const configFile = join(dir, 'config.json');
  const queueFile = join(dir, 'queue.json');
  const originalConfig = '{"features":{"hud":true}}';
  const originalQueue = JSON.stringify([{ id: 'q-1', sessionId: 's1', text: 'keep', state: 'pending' }]);
  writeFileSync(configFile, originalConfig);
  writeFileSync(queueFile, originalQueue);
  chmodSync(configFile, 0o000);
  chmodSync(queueFile, 0o000);
  try {
    assert.throws(() => updateDevinppConfig((existing) => ({ ...existing, injected: true }), configFile), /EACCES|EPERM/);
    assert.throws(() => addQueueItem(queueFile, 's1', 'should not land'), /EACCES|EPERM/);
  } finally {
    chmodSync(configFile, 0o600);
    chmodSync(queueFile, 0o600);
  }
  assert.equal(readFileSync(configFile, 'utf8'), originalConfig, 'config must be untouched after a read error');
  assert.equal(readFileSync(queueFile, 'utf8'), originalQueue, 'queue must be untouched after a read error');
  rmSync(dir, { recursive: true, force: true });
});

test('CdpInjector dedupes overlapping ticks and an in-flight tick cannot outlive stop()', async () => {
  let targetRequests = 0;
  const fakeCdp = createServer((_req, res) => {
    targetRequests += 1;
    res.end(JSON.stringify([{ type: 'page', url: 'vscode-file://workbench', webSocketDebuggerUrl: 'ws://127.0.0.1:1/dead' }]));
  });
  await new Promise((resolve) => fakeCdp.listen(0, '127.0.0.1', () => resolve(undefined)));
  try {
    const port = (fakeCdp.address() as { port: number }).port;
    const slowState = async () => { await new Promise((resolve) => setTimeout(resolve, 60)); return {}; };
    const injector = new CdpInjector(port, slowState);

    const first = injector.tick();
    const overlapStart = Date.now();
    await injector.tick();
    assert.ok(Date.now() - overlapStart < 50, 'overlapping tick must return current state without doing work');
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(targetRequests, 1, 'overlapping tick must not probe CDP twice');
    await first;

    // stop() mid-flight: the surviving tick must not reopen a socket or overwrite 'detached'
    const inFlight = injector.tick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    injector.stop();
    const stateAfter = await inFlight;
    assert.equal(stateAfter, 'detached');
    assert.equal(injector.state, 'detached', 'an orphaned tick must not resurrect the injector state');
  } finally {
    fakeCdp.close();
  }
});

test('findDevinDesktopMainProcess selects only the main Electron process', () => {
  const entry = (pid: number, ppid: number, command: string) => ({ pid, ppid, rssBytes: 0, cpuPct: 0, lstart: 'Thu Dec 18 21:00:00 2026', command });
  const entries = [
    entry(100, 1, '/Applications/Devin.app/Contents/Frameworks/Devin Helper.app/Contents/MacOS/Devin Helper --type=renderer'),
    entry(101, 100, '/Applications/Devin.app/Contents/MacOS/Devin --type=renderer'),
    entry(102, 1, '/Applications/Devin.app/Contents/Resources/app/extensions/windsurf/devin/bin/devin acp'),
    entry(99, 1, '/Applications/Devin.app/Contents/MacOS/Devin'),
    entry(98, 99, '/Applications/Devin.app/Contents/MacOS/Devin --type=gpu-process'),
  ];
  const found = findDevinDesktopMainProcess(entries);
  assert.equal(found?.pid, 99);
  assert.equal(findDevinDesktopMainProcess(entries.filter((e) => e.pid !== 99)), null);
  const withArgs = [entry(50, 1, '/Applications/Devin.app/Contents/MacOS/Devin --remote-debugging-port=9222')];
  assert.equal(findDevinDesktopMainProcess(withArgs)?.pid, 50);
  assert.equal(findDevinDesktopMainProcess([]), null);
});

test('assessRuntimeHealth covers all four overall states', () => {
  const mainProc = { pid: 42, ppid: 1, rssBytes: 0, cpuPct: 0, lstart: 'Thu Dec 18 21:00:00 2026', command: '/Applications/Devin.app/Contents/MacOS/Devin' };
  const daemon = { status: 'running' as const, pid: 1, port: 3426, address: 'http://127.0.0.1:3426', uptimeSec: 10, eventLoopLagMs: 1, maxEventLoopLagMs: 5, launchdInstalled: true, launchdRunning: true };
  const base = { entries: [mainProc], cdpPort: 9222, cdpReachable: true, injectorState: 'live' as const, injectorError: null, activeTurnsCount: 0, daemon };
  const ready = assessRuntimeHealth(base);
  assert.equal(ready.overall, 'ready');
  assert.equal(ready.devinApp.status, 'running_attached');
  assert.equal(ready.devinApp.unattached, false);
  assert.equal(ready.nextAction.kind, 'none');

  const needsMount = assessRuntimeHealth({ ...base, cdpReachable: false });
  assert.equal(needsMount.overall, 'needs_mount');
  assert.equal(needsMount.devinApp.status, 'running_unattached');
  assert.equal(needsMount.devinApp.unattached, true);
  assert.equal(needsMount.nextAction.kind, 'restart_mount_desktop');

  const stopped = assessRuntimeHealth({ ...base, entries: [] });
  assert.equal(stopped.overall, 'desktop_stopped');
  assert.equal(stopped.devinApp.status, 'stopped');
  assert.equal(stopped.nextAction.kind, 'launch_desktop');

  const degraded = assessRuntimeHealth({ ...base, injectorState: 'detached' });
  assert.equal(degraded.overall, 'degraded');
  const degradedDaemon = assessRuntimeHealth({ ...base, daemon: { ...daemon, status: 'degraded' as const } });
  assert.equal(degradedDaemon.overall, 'degraded');
  const notInstalled = assessRuntimeHealth({ ...base, entries: [], appInstalled: false });
  assert.equal(notInstalled.overall, 'desktop_stopped');
  assert.equal(notInstalled.devinApp.status, 'not_installed');
});

test('selectMacosLaunchAction implements the truth table', () => {
  assert.equal(selectMacosLaunchAction(false, false), 'launch_new');
  assert.equal(selectMacosLaunchAction(false, true), 'launch_new');
  assert.equal(selectMacosLaunchAction(true, true), 'reuse_running');
  assert.equal(selectMacosLaunchAction(true, false), 'restart_and_mount');
});

test('AutoTakeoverController enforces grace, consecutive misses, pauses, and backoff', async () => {
  let nowMs = 100_000;
  const takeovers: Array<{ pid: number; lstart: string }> = [];
  let nextResult: { ok: boolean; error?: string } = { ok: true };
  const controller = new AutoTakeoverController({
    enabled: true,
    now: () => nowMs,
    onTakeover: async (input) => {
      takeovers.push(input);
      return nextResult;
    },
  });
  const running = { appRunning: true, pid: 42, lstart: 'Thu Dec 18 21:00:00 2026', cdpReachable: false, injectorState: 'detached' as const, activeTurnsCount: 0 };

  controller.markManagedLaunch();
  assert.equal((await controller.observe(running)).status, 'watching');
  assert.equal(takeovers.length, 0);

  nowMs += 11_000;
  assert.equal((await controller.observe({ ...running, appRunning: false })).status, 'watching');

  assert.equal((await controller.observe(running)).consecutiveUnattached, 1);
  assert.equal(takeovers.length, 0);
  assert.equal((await controller.observe(running)).consecutiveUnattached, 2);
  assert.equal(takeovers.length, 0);

  const activeTurn = await controller.observe({ ...running, activeTurnsCount: 1 });
  assert.equal(activeTurn.status, 'paused_active_turn');
  assert.equal(takeovers.length, 0);

  const third = await controller.observe(running);
  assert.equal(third.consecutiveUnattached, CONSECUTIVE_FAILS_BEFORE_TAKEOVER);
  assert.equal(third.status, 'taking_over');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(takeovers.length, 1);
  assert.deepEqual(takeovers[0], { pid: 42, lstart: 'Thu Dec 18 21:00:00 2026' });

  nowMs += 11_000;
  const ready = await controller.observe({ ...running, cdpReachable: true, injectorState: 'live' as const });
  assert.equal(ready.status, 'ready');
  const degraded = await controller.observe({ ...running, cdpReachable: true, injectorState: 'detached' });
  assert.equal(degraded.status, 'degraded');
  assert.equal(takeovers.length, 1);

  nowMs += 11_000;
  nextResult = { ok: false, error: 'quit_timeout' };
  const controller2 = new AutoTakeoverController({
    enabled: true,
    now: () => nowMs,
    onTakeover: async (input) => { takeovers.push(input); return nextResult; },
  });
  for (let i = 0; i < CONSECUTIVE_FAILS_BEFORE_TAKEOVER; i += 1) await controller2.observe(running);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(takeovers.length, 2);
  const paused = await controller2.observe(running);
  assert.equal(paused.status, 'paused_instance');
  assert.equal(paused.lastError, 'quit_timeout');
  const beforeLen = takeovers.length;
  for (let i = 0; i < 5; i += 1) await controller2.observe(running);
  assert.equal(takeovers.length, beforeLen);
  const newInstance = await controller2.observe({ ...running, pid: 43 });
  assert.notEqual(newInstance.status, 'paused_instance');

  const controller3 = new AutoTakeoverController({
    enabled: true,
    now: () => nowMs,
    onTakeover: async () => ({ ok: true }),
  });
  (controller3 as any)['#restartTimestamps'] = [];
  const state3 = await controller3.observe({ ...running, cdpReachable: true, injectorState: 'live' as const });
  assert.equal(state3.status, 'ready');
  controller3.setEnabled(false);
  assert.equal((await controller3.observe(running)).status, 'off');
});

test('wake detector fires on wall-vs-mono skew and on wall gap, not on normal ticks', () => {
  const detect = createWakeDetector();
  assert.equal(detect(0, 0), 0);
  assert.equal(detect(4_000, 4_000), 0);
  assert.equal(detect(8_500, 8_400), 0);
  // sleep signature: wall clock jumped 2 minutes while monotonic only ticked ~4s
  const gap = detect(128_500, 12_400);
  assert.ok(gap > 0, 'wall-vs-mono skew should be detected as a wake');
  assert.equal(detect(132_500, 16_400), 0);
  // platform where monotonic ticks through sleep: wall gap alone still detects
  assert.ok(detect(232_500, 116_400) > 0, 'large wall gap should be detected as a wake');
  const strict = createWakeDetector({ minSkewMs: 60_000, minGapMs: 300_000 });
  assert.equal(strict(0, 0), 0);
  assert.equal(strict(30_000, 5_000), 0);
  assert.ok(strict(400_000, 10_000) > 0);
});

test('AutoTakeoverController never accumulates misses during post-wake grace', async () => {
  let nowMs = 1_000_000;
  const takeovers: Array<{ pid: number; lstart: string }> = [];
  const controller = new AutoTakeoverController({
    enabled: true,
    now: () => nowMs,
    onTakeover: async (input) => { takeovers.push(input); return { ok: true }; },
  });
  const running = { appRunning: true, pid: 42, lstart: 'x', cdpReachable: false, injectorState: 'detached' as const, activeTurnsCount: 0 };

  assert.equal((await controller.observe(running)).consecutiveUnattached, 1);

  nowMs += 120_000; // daemon ticks again right after a 2-minute sleep
  const woken = await controller.observe({ ...running, wakeGapMs: 120_000 });
  assert.equal(woken.status, 'watching');
  assert.equal(woken.consecutiveUnattached, 0, 'misses must not accumulate inside wake grace');
  assert.equal(woken.wakeGraceUntil, new Date(nowMs + WAKE_GRACE_MS).toISOString());

  for (let i = 0; i < 5; i += 1) {
    nowMs += 4_000;
    const state = await controller.observe(running);
    assert.equal(state.consecutiveUnattached, 0);
    assert.equal(state.status, 'watching');
  }
  assert.equal(takeovers.length, 0, 'no takeover during post-wake grace');

  nowMs += 12_000; // past the 30s grace window
  assert.equal((await controller.observe(running)).consecutiveUnattached, 1);
  assert.equal((await controller.observe(running)).consecutiveUnattached, 2);
  const third = await controller.observe(running);
  assert.equal(third.status, 'taking_over');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(takeovers.length, 1, 'takeover still works once grace expired and misses accumulate');
});

test('AutoTakeoverController backoff engages after hourly restart cap', async () => {
  let nowMs = 200_000;
  const controller = new AutoTakeoverController({
    enabled: true,
    now: () => nowMs,
    onTakeover: async () => ({ ok: true }),
  });
  const running = { appRunning: true, pid: 42, lstart: 'x', cdpReachable: false, injectorState: 'detached' as const, activeTurnsCount: 0 };
  for (let round = 0; round < MAX_RESTARTS_PER_HOUR; round += 1) {
    nowMs += 11_000;
    for (let i = 0; i < CONSECUTIVE_FAILS_BEFORE_TAKEOVER; i += 1) {
      await controller.observe(running);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
    const mid = controller.getState();
    if (mid.restartsInLastHour >= MAX_RESTARTS_PER_HOUR) break;
    nowMs += 11_000;
    await controller.observe({ ...running, cdpReachable: true, injectorState: 'live' as const });
    nowMs += 11_000;
  }
  nowMs += 11_000;
  let state = controller.getState();
  assert.equal(state.restartsInLastHour, MAX_RESTARTS_PER_HOUR);
  for (let i = 0; i < CONSECUTIVE_FAILS_BEFORE_TAKEOVER; i += 1) {
    state = await controller.observe(running);
  }
  assert.equal(state.status, 'backoff');
});

test('servicePlist PATH includes node bin dir, ~/.local/bin, and Devin.app bin', () => {
  const plist = servicePlist('/repo');
  const pathMatch = plist.match(/<key>PATH<\/key><string>([^<]+)<\/string>/);
  assert.ok(pathMatch, 'PATH key present');
  const dirs = pathMatch![1].split(':');
  assert.equal(dirs[0], dirname(process.execPath));
  assert.equal(new Set(dirs).size, dirs.length, 'PATH entries deduplicated');
  assert.ok(dirs.some((dir) => dir.endsWith('.local/bin')));
  assert.ok(dirs.includes('/Applications/Devin.app/Contents/Resources/app/extensions/windsurf/devin/bin'));
  assert.ok(dirs.includes('/opt/homebrew/bin'));
});

test('doctor and desktop routes enforce remote fail-closed scope', () => {
  assert.equal(requiredRemoteScope('GET', '/api/doctor'), 'deny');
  assert.equal(requiredRemoteScope('POST', '/api/doctor/fix'), 'deny');
  assert.equal(requiredRemoteScope('POST', '/api/desktop/launch'), 'deny');
  assert.equal(requiredRemoteScope('POST', '/api/desktop/activate'), 'deny');
  assert.equal(requiredRemoteScope('POST', '/api/desktop/auto-takeover'), 'deny');
  assert.equal(requiredRemoteScope('GET', '/tray'), 'deny');
  assert.equal(requiredRemoteScope('GET', '/api/cli-bridge'), 'deny');
  assert.equal(requiredRemoteScope('POST', '/api/cli-bridge/config'), 'deny');
  assert.equal(requiredRemoteScope('POST', '/api/cli-bridge/mcp/toggle'), 'deny');
  assert.equal(requiredRemoteScope('POST', '/api/cli-bridge/forward/start'), 'deny');
  assert.equal(requiredRemoteScope('GET', '/api/prompts'), 'deny');
  assert.equal(requiredRemoteScope('POST', '/api/prompts'), 'deny');
  assert.equal(requiredRemoteScope('POST', '/api/prompts/expand'), 'deny');
  assert.equal(requiredRemoteScope('POST', '/api/prompts/reset'), 'deny');
  assert.equal(requiredRemoteScope('POST', '/api/cli-bridge/launch-session'), 'deny');
  assert.equal(requiredRemoteScope('GET', '/api/hud-state'), 'deny');
  assert.equal(requiredRemoteScope('GET', '/api/tasks'), 'deny');
  assert.equal(requiredRemoteScope('POST', '/api/tasks'), 'deny');
  assert.equal(requiredRemoteScope('POST', '/api/tasks/start'), 'deny');
  assert.equal(requiredRemoteScope('GET', '/api/health'), 'read');
});

test('daemon doctor health and auto-takeover HTTP routes work locally', { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-doctor-api-'));
  const ledgerDir = join(dir, 'ledger');
  const cliDir = join(dir, '.local', 'share', 'devin', 'cli');
  mkdirSync(ledgerDir, { recursive: true });
  mkdirSync(cliDir, { recursive: true });
  const configPath = join(dir, 'config.json');
  writeFileSync(configPath, JSON.stringify({ features: {} }));
  const dbPath = join(cliDir, 'sessions.db');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, last_activity_at INTEGER)');
  db.exec('CREATE TABLE message_nodes (session_id TEXT, node_id INTEGER, created_at INTEGER, chat_message TEXT, metadata TEXT)');
  db.close();
  const port = testPort();
  const child = spawn(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'serve'], {
    env: {
      ...process.env,
      HOME: dir,
      DEVINPP_PORT: port,
      DEVINPP_LEDGER_DIR: ledgerDir,
      DEVINPP_CONFIG_PATH: configPath,
      DEVINPP_RESCUE_SCAN_MS: '60000',
      DEVINPP_CONTINUITY_SCAN_MS: '60000',
      DEVINPP_NOTIFY_SCAN_MS: '60000',
      DEVINPP_CACHE_KEEPALIVE_SCAN_MS: '60000',
      DEVINPP_CLOUD_OFFICIAL_SCAN_MS: '60000',
      DEVINPP_MIDDLEWARE_TICK_MS: '60000',
      DEVINPP_CDP_PORT: '19992',
      DEVINPP_NOTIFY: '0',
      DEVIN_BIN: join(process.cwd(), 'fixtures', 'fake-devin-noop.mjs'),
      DEVIN_CLI_BIN: join(process.cwd(), 'fixtures', 'fake-devin-cli.mjs'),
      DEVINPP_PROMPTS_PATH: join(dir, 'prompt-presets.json'),
      DEVINPP_TASKS_PATH: join(dir, 'task-board.json'),
      DEVIN_CONFIG_PATH: join(dir, 'devin-config.json'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const local = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}`, init);
  const postJson = (path: string, body: any) => local(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    let ready = false;
    for (let index = 0; index < 160 && !ready; index++) {
      try { ready = (await local('/api/health')).ok; } catch { await new Promise((resolve) => setTimeout(resolve, 25)); }
    }
    assert.equal(ready, true, output);

    const healthRes = await local('/api/health');
    const health = await healthRes.json() as any;
    assert.equal('runtimeHealth' in health, true);
    assert.equal('autoTakeover' in health, true);
    assert.equal(health.autoTakeover.enabled, false);

    const diagWrite = await postJson('/api/diagnostics/log', { role: 'test-client', event: 'test.event', detail: { state: 'ok', count: 1 } });
    assert.equal(diagWrite.status, 202);
    const diagInvalid = await postJson('/api/diagnostics/log', { role: 'test-client', event: 'test.invalid', detail: { nested: { no: true } } });
    assert.equal(diagInvalid.status, 400);
    const rateResults = await Promise.all(Array.from({ length: 5 }, (_, index) => postJson('/api/diagnostics/log', { role: 'rate-test', event: `rate.${index}` })));
    assert.equal(rateResults.filter((res) => res.status === 202).length, 4);
    assert.equal(rateResults.filter((res) => res.status === 429).length, 1);
    const bundleRes = await local('/api/diagnostics/bundle');
    assert.equal(bundleRes.status, 200);
    const bundle = await bundleRes.json() as any;
    assert.equal(bundle.system.version, health.version);
    assert.equal(bundle.system.node, process.version);
    assert.equal(typeof bundle.system.uptimeSec, 'number');
    assert.ok(Array.isArray(bundle.recentEvents));
    const funnelEvent = bundle.recentEvents.find((entry: any) => entry.event === 'test.event');
    assert.ok(funnelEvent, 'funnel event present in diagnostics bundle');
    assert.equal(funnelEvent.role, 'test-client');
    assert.equal(funnelEvent.pid, health.pid);
    assert.equal(funnelEvent.state, 'ok');
    assert.ok(bundle.recentEvents.some((entry: any) => entry.event === 'daemon.boot'));
    assert.ok(bundle.recentEvents.some((entry: any) => entry.event === 'daemon.listen'));

    const doctorRes = await local('/api/doctor');
    assert.equal(doctorRes.status, 200);
    const doctor = await doctorRes.json() as any;
    assert.ok(['pass', 'warn', 'fail'].includes(doctor.overall));
    const checkIds = doctor.checks.map((check: any) => check.id);
    for (const required of ['node', 'daemon', 'desktop', 'hud', 'devin_cli', 'hooks', 'processes', 'skills']) {
      assert.ok(checkIds.includes(required), `missing check ${required}`);
    }
    assert.equal(doctor.checks.find((check: any) => check.id === 'node').status, 'pass');
    assert.ok(doctor.runtimeHealth, 'doctor includes runtimeHealth');
    assert.ok(['running_attached', 'running_unattached', 'stopped', 'not_installed'].includes(doctor.runtimeHealth.devinApp.status));
    assert.equal(typeof doctor.runtimeHealth.devinApp.unattached, 'boolean');

    const toggleOn = await postJson('/api/desktop/auto-takeover', { enabled: true });
    assert.equal(toggleOn.status, 200);
    const toggleBody = await toggleOn.json() as any;
    assert.equal(toggleBody.autoTakeover.enabled, true);
    const persisted = JSON.parse(readFileSync(configPath, 'utf8'));
    assert.equal(persisted.features.autoTakeover, true);
    const toggleOff = await postJson('/api/desktop/auto-takeover', { enabled: false });
    assert.equal((await toggleOff.json() as any).autoTakeover.enabled, false);
    assert.equal((await postJson('/api/desktop/auto-takeover', {})).status, 400);

    const activate = await postJson('/api/desktop/activate', {});
    assert.equal(activate.status, 200);

    const unknownFix = await postJson('/api/doctor/fix', { action: 'nonsense' });
    assert.equal(unknownFix.status, 400);

    // phase F1: cli-bridge / prompts / tasks
    const bridgeRes = await local('/api/cli-bridge');
    assert.equal(bridgeRes.status, 200);
    const bridge = await bridgeRes.json() as any;
    assert.equal(bridge.binaryError, null);
    assert.ok(bridge.binaries.preferredBinary?.endsWith('fake-devin-cli.mjs'));
    assert.equal(bridge.daemon.running, true);
    assert.equal(bridge.daemon.pid, 4242);
    assert.equal(bridge.daemon.sessionsLoaded, 7);
    assert.equal(bridge.sandbox.supported, true);
    assert.equal(bridge.mcp.servers.length, 2);
    assert.equal(bridge.mcp.servers[0].name, 'linear');
    assert.equal(bridge.rules.items.length, 2);
    assert.equal(bridge.plugins.items.length, 2);
    assert.equal(bridge.doctor.ok, true);
    assert.equal(bridge.doctor.checks.length, 2);
    assert.equal(bridge.config.exists, false);

    const cfgWrite = await postJson('/api/cli-bridge/config', { compactionThresholdTokens: 200000, approvalMode: 'smart' });
    assert.equal(cfgWrite.status, 200);
    const cfgBody = await cfgWrite.json() as any;
    assert.equal(cfgBody.config.compactionThresholdTokens, 200000);
    assert.equal(cfgBody.config.approvalMode, 'smart');
    const cfgBad = await postJson('/api/cli-bridge/config', { compactionThresholdTokens: 10 });
    assert.equal(cfgBad.status, 400);

    const promptsRes = await local('/api/prompts');
    assert.equal(promptsRes.status, 200);
    const promptsBody = await promptsRes.json() as any;
    assert.equal(promptsBody.presets.length, 9);
    assert.ok(promptsBody.presets.every((p: any) => p.builtin === true));
    assert.ok(promptsBody.presets.every((p: any) => p.customized === false));

    const expandRes = await postJson('/api/prompts/expand', { preset: 'restate', args: '登录按钮失效' });
    assert.equal(expandRes.status, 200);
    const expandBody = await expandRes.json() as any;
    assert.equal(expandBody.ok, true);
    assert.match(expandBody.text, /登录按钮失效/);
    assert.match(expandBody.text, /Restate in your own words/);

    const expandEmpty = await postJson('/api/prompts/expand', { preset: 'restate', args: '' });
    assert.equal(expandEmpty.status, 200);
    const emptyBody = await expandEmpty.json() as any;
    assert.equal(emptyBody.ok, true);
    assert.ok(!emptyBody.text.includes('$ARGUMENTS'));

    const overrideRes = await postJson('/api/prompts', { slug: 'empirical', title: '我的实证', body: 'custom $ARGUMENTS' });
    assert.equal(overrideRes.status, 200);
    const afterOverride = await local('/api/prompts');
    const overridden = ((await afterOverride.json() as any).presets as any[]).find((p) => p.slug === 'empirical');
    assert.equal(overridden.customized, true);
    assert.equal(overridden.body, 'custom $ARGUMENTS');
    const resetRes = await postJson('/api/prompts/reset', { slug: 'empirical' });
    assert.equal(resetRes.status, 200);
    const afterReset = await local('/api/prompts');
    const reverted = ((await afterReset.json() as any).presets as any[]).find((p) => p.slug === 'empirical');
    assert.equal(reverted.customized, false);
    assert.match(reverted.body, /Be empirical/);

    const hudRes = await local('/api/hud-state');
    assert.equal(hudRes.status, 200);
    const hudBody = await hudRes.json() as any;
    assert.equal(hudBody.ok, true);
    assert.equal(typeof hudBody.port, 'number');
    assert.equal(typeof hudBody.activeTurnsCount, 'number');
    assert.equal(typeof hudBody.runningCount, 'number');
    assert.equal(typeof hudBody.waitingCount, 'number');
    assert.ok('weeklyQuotaPct' in hudBody);
    assert.ok('cliSkew' in hudBody);
    assert.ok('primeSession' in hudBody);
    assert.ok(JSON.stringify(hudBody).length < 4096, 'hud-state stays compact');

    const launchBad = await postJson('/api/cli-bridge/launch-session', { prompt: '' });
    assert.equal(launchBad.status, 400);
    const launchBadMode = await postJson('/api/cli-bridge/launch-session', { prompt: 'x', permissionMode: 'yolo' });
    assert.equal(launchBadMode.status, 400);
    const launchBadCwd = await postJson('/api/cli-bridge/launch-session', { prompt: 'x', cwd: '/no/such/dir-xyz' });
    assert.equal(launchBadCwd.status, 400);
    const launchBadModel = await postJson('/api/cli-bridge/launch-session', { prompt: 'x', model: 'bad model!' });
    assert.equal(launchBadModel.status, 400);
    const launchOk = await postJson('/api/cli-bridge/launch-session', { prompt: 'test prompt', cwd: process.cwd(), permissionMode: 'smart', sandbox: true });
    assert.equal(launchOk.status, 200);
    const launchBody = await launchOk.json() as any;
    assert.equal(launchBody.ok, true);
    assert.equal(typeof launchBody.pid, 'number');
    assert.ok(launchBody.command[0].endsWith('fake-devin-cli.mjs'));
    assert.ok(launchBody.command.includes('--print'));
    assert.ok(launchBody.command.includes('--sandbox'));
    assert.ok(launchBody.command.includes('--permission-mode'));
    assert.ok(!launchBody.command.includes('test prompt'), 'prompt never exposed verbatim in command echo');

    const newPreset = await postJson('/api/prompts', { slug: 'my-test', title: '测试预设', body: 'do $1 now', tags: ['x'] });
    assert.equal(newPreset.status, 200);
    const expandCustom = await postJson('/api/prompts/expand', { preset: 'my-test', args: 'that' });
    assert.equal((await expandCustom.json() as any).text, 'do that now');

    const tasksRes = await local('/api/tasks');
    assert.equal(tasksRes.status, 200);
    assert.equal((await tasksRes.json() as any).tasks.length, 0);
    const createRes = await postJson('/api/tasks', { title: '第一件事', body: '细节', priority: 'high' });
    assert.equal(createRes.status, 200);
    const created = (await createRes.json() as any).task;
    assert.equal(created.id, 'T-1');
    assert.equal(created.status, 'todo');
    const updRes = await postJson('/api/tasks/update', { id: 'T-1', status: 'in_progress' });
    assert.equal((await updRes.json() as any).task.status, 'in_progress');
    const badUpd = await postJson('/api/tasks/update', { id: 'T-1', status: 'bogus' });
    assert.equal(badUpd.status, 400);
    const delRes = await postJson('/api/tasks/delete', { id: 'T-1' });
    assert.equal(delRes.status, 200);
    const create2 = await postJson('/api/tasks', { title: '第二件事' });
    assert.equal((await create2.json() as any).task.id, 'T-2');

    const trayRes = await local('/tray');
    assert.equal(trayRes.status, 200);
    assert.match(await trayRes.text(), /__devinppTrayRefresh/);
    const logoRes = await local('/design/devinpp-logo.svg');
    assert.equal(logoRes.status, 200);
    assert.equal(logoRes.headers.get('content-type'), 'image/svg+xml');
    const faviconRes = await local('/design/devinpp-favicon.svg');
    assert.equal(faviconRes.status, 200);
    assert.match(await faviconRes.text(), /rx="28" fill="#171717"/);
  } finally {
    await killAndWait(child);
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- phase F1 unit tests ----------

test('updateDevinConfig validates, preserves unknown keys, and writes atomically with 0600', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-devincfg-'));
  const configPath = join(dir, 'config.json');
  writeFileSync(configPath, JSON.stringify({
    secrets_do_not_touch: { api_key: 'sk-test-preserved' },
    agent: { custom_unknown: 'keepme', compaction_threshold_tokens: 100000 },
    theme_mode: 'dark',
  }));
  const updated = updateDevinConfig({ compactionThresholdTokens: 250000, subagentModel: 'swe-2.1', approvalMode: 'accept-edits', respectWorkspaceTrust: true }, configPath);
  assert.equal(updated.compactionThresholdTokens, 250000);
  assert.equal(updated.subagentModel, 'swe-2.1');
  assert.equal(updated.approvalMode, 'accept-edits');
  assert.equal(updated.respectWorkspaceTrust, true);
  const raw = JSON.parse(readFileSync(configPath, 'utf8'));
  assert.equal(raw.secrets_do_not_touch.api_key, 'sk-test-preserved');
  assert.equal(raw.agent.custom_unknown, 'keepme');
  assert.equal(raw.theme_mode, 'dark');
  const mode = statSync(configPath).mode & 0o777;
  assert.equal(mode, 0o600, `expected 0600, got ${mode.toString(8)}`);
  // null deletes keys
  const cleared = updateDevinConfig({ compactionThresholdTokens: null, subagentModel: null }, configPath);
  assert.equal(cleared.compactionThresholdTokens, null);
  assert.equal(cleared.subagentModel, null);
  assert.equal(JSON.parse(readFileSync(configPath, 'utf8')).agent.custom_unknown, 'keepme');
  // validation rejects before writing
  const before = readFileSync(configPath, 'utf8');
  assert.throws(() => updateDevinConfig({ compactionThresholdTokens: 10 }, configPath), /50000/);
  assert.throws(() => updateDevinConfig({ compactionThresholdTokens: 999999 }, configPath), /500000/);
  assert.throws(() => updateDevinConfig({ approvalMode: 'yolo' as any }, configPath), /approvalMode/);
  assert.throws(() => updateDevinConfig({ subagentModel: 'bad model!' }, configPath), /subagentModel/);
  assert.equal(readFileSync(configPath, 'utf8'), before, 'rejected writes must not touch the file');
  rmSync(dir, { recursive: true, force: true });
});

test('readDevinConfig never exposes raw file contents, only safe typed fields', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-devincfg-read-'));
  const configPath = join(dir, 'config.json');
  writeFileSync(configPath, JSON.stringify({
    token: 'secret-token',
    permissions: { allow: ['a', 'b', 'c'] },
    local_tools_approval_mode: 'normal',
  }));
  const cfg = readDevinConfig(configPath);
  assert.equal(cfg.exists, true);
  assert.equal(cfg.permissionsAllowCount, 3);
  assert.equal(cfg.approvalMode, 'normal');
  assert.equal('token' in cfg, false);
  assert.equal(JSON.stringify(cfg).includes('secret-token'), false);
  const missing = readDevinConfig(join(dir, 'nope.json'));
  assert.equal(missing.exists, false);
  rmSync(dir, { recursive: true, force: true });
});

test('expandPromptTemplate handles positional, quoted, named, $ARGUMENTS and $$ escapes', () => {
  const r1 = expandPromptTemplate('do $1 then $2', 'alpha beta');
  assert.deepEqual(r1, { ok: true, text: 'do alpha then beta' });
  const r2 = expandPromptTemplate('x[$1]y[$2]', '"two words" single');
  assert.deepEqual(r2, { ok: true, text: 'x[two words]y[single]' });
  const r3 = expandPromptTemplate("q[$1]", "'quoted arg'");
  assert.deepEqual(r3, { ok: true, text: 'q[quoted arg]' });
  const r4 = expandPromptTemplate('all: $ARGUMENTS', '  a b c  ');
  assert.deepEqual(r4, { ok: true, text: 'all: a b c' });
  const r5 = expandPromptTemplate('literal $$1 $$ARGUMENTS', 'x');
  assert.deepEqual(r5, { ok: true, text: 'literal $1 $ARGUMENTS' });
  const r6 = expandPromptTemplate('env $TARGET end', 'TARGET=prod extra');
  assert.deepEqual(r6, { ok: true, text: 'env prod end' });
  const r7 = expandPromptTemplate('need $MISSING_VAR', 'nothing');
  assert.equal(r7.ok, false);
  if (!r7.ok) assert.deepEqual(r7.missing, ['MISSING_VAR']);
  const r8 = expandPromptTemplate('$3 missing', 'one');
  assert.deepEqual(r8, { ok: true, text: ' missing' });
  const r9 = expandPromptTemplate('$1$2$3$4$5$6$7$8$9', 'a b c d e f g h i');
  assert.deepEqual(r9, { ok: true, text: 'abcdefghi' });
});

test('prompt preset store seeds lauren builtins and supports crud lifecycle', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-presets-'));
  process.env.DEVINPP_PROMPTS_PATH = join(dir, 'presets.json');
  try {
    const initial = listPromptPresets();
    assert.equal(initial.length, 9);
    assert.ok(initial.every((p) => p.builtin === true));
    assert.equal(initial[0].slug, 'restate');
    assert.ok(initial.every((p) => p.customized === false));
    const slugs = initial.map((p) => p.slug);
    for (const expected of ['restate', 'delusional', 'empirical', 'audit-docs', 'reframe', 'invariants', 'demo-first', 'prune-comments', 'catchup']) {
      assert.ok(slugs.includes(expected), `builtin ${expected} present`);
    }
    assert.match(initial[0].body, /Restate in your own words/);
    const custom = upsertPromptPreset({ slug: 'my-slug', title: '自定义', body: 'run $ARGUMENTS', tags: ['t'] });
    assert.equal(custom.slug, 'my-slug');
    assert.equal(listPromptPresets().length, 10);
    const updated = upsertPromptPreset({ slug: 'my-slug', title: '自定义v2', body: 'v2 body' });
    assert.equal(updated.id, custom.id);
    assert.equal(updated.body, 'v2 body');
    assert.equal(listPromptPresets().length, 10);
    assert.equal(deletePromptPreset(custom.id), true);
    assert.equal(listPromptPresets().length, 9);
    assert.throws(() => deletePromptPreset(initial[0].id), /builtin/);
    assert.throws(() => upsertPromptPreset({ slug: 'BAD SLUG', title: 'x', body: 'y' }), /slug/);
  } finally {
    delete process.env.DEVINPP_PROMPTS_PATH;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('builtin prompt presets can be overridden and reset cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-presets-'));
  process.env.DEVINPP_PROMPTS_PATH = join(dir, 'presets.json');
  try {
    const original = listPromptPresets().find((p) => p.slug === 'restate');
    assert.ok(original);
    const override = upsertPromptPreset({ slug: 'restate', title: '我的复述', body: 'custom body $ARGUMENTS' });
    assert.equal(override.builtin, true);
    assert.equal(override.customized, true);
    const listed = listPromptPresets().find((p) => p.slug === 'restate');
    assert.equal(listed?.body, 'custom body $ARGUMENTS');
    assert.equal(listed?.customized, true);
    assert.equal(listed?.originalBody, original.body);
    assert.equal(listPromptPresets().length, 9, 'override must not duplicate the builtin');
    assert.throws(() => deletePromptPreset('restate'), /reset/);
    const reset = resetPromptPreset('restate');
    assert.equal(reset.ok, true);
    const reverted = listPromptPresets().find((p) => p.slug === 'restate');
    assert.equal(reverted?.body, original.body);
    assert.equal(reverted?.customized, false);
    const resetAgain = resetPromptPreset('restate');
    assert.equal(resetAgain.ok, true, 'reset on unmodified builtin is a no-op success');
    const resetBogus = resetPromptPreset('no-such-slug');
    assert.equal(resetBogus.ok, false);
  } finally {
    delete process.env.DEVINPP_PROMPTS_PATH;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('expand with empty args leaves no placeholder and trims trailing blank lines', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-presets-'));
  process.env.DEVINPP_PROMPTS_PATH = join(dir, 'presets.json');
  try {
    const result = expandPromptPreset('restate', '');
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.ok(!result.text.includes('$ARGUMENTS'), 'no leftover placeholder');
      assert.match(result.text, /Restate in your own words/);
      assert.equal(result.text, result.text.trimEnd(), 'no trailing whitespace');
      assert.match(result.text, /Context:$/, 'context label retained, blank tail trimmed');
    }
    const direct = expandPromptTemplate('line1\n\n\n\n$ARGUMENTS\n', '');
    assert.ok(direct.ok);
    if (direct.ok) assert.equal(direct.text, 'line1');
  } finally {
    delete process.env.DEVINPP_PROMPTS_PATH;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('task board uses monotonic T-N numbering that survives deletes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-tasks-'));
  process.env.DEVINPP_TASKS_PATH = join(dir, 'tasks.json');
  try {
    const t1 = createTask({ title: 'first', body: 'body1', priority: 'high' });
    assert.equal(t1.id, 'T-1');
    assert.equal(t1.status, 'todo');
    assert.equal(t1.priority, 'high');
    const t2 = createTask({ title: 'second' });
    assert.equal(t2.id, 'T-2');
    assert.equal(t2.priority, 'normal');
    assert.equal(deleteTask('T-1'), true);
    const t3 = createTask({ title: 'third' });
    assert.equal(t3.id, 'T-3', 'numbering must never reuse deleted T-2/T-1 slots');
    const updated = updateTask('T-2', { status: 'in_progress', sessionId: 'sess-abc' });
    assert.equal(updated?.status, 'in_progress');
    assert.equal(updated?.sessionId, 'sess-abc');
    const cleared = updateTask('T-2', { sessionId: null });
    assert.equal(cleared && 'sessionId' in cleared, false);
    assert.throws(() => updateTask('T-2', { status: 'bogus' as any }), /status/);
    assert.equal(updateTask('T-999', { status: 'done' }), null);
    assert.equal(formatTaskPrompt(t3), '[T-3] third');
    assert.equal(formatTaskPrompt({ ...t3, body: 'details here' }), '[T-3] third\n\ndetails here');
    const mode = statSync(join(dir, 'tasks.json')).mode & 0o777;
    assert.equal(mode, 0o600);
    assert.equal(listTasks().length, 2);
  } finally {
    delete process.env.DEVINPP_TASKS_PATH;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cli-bridge snapshot uses stale-while-revalidate cache for instant warm reads', async () => {
  process.env.DEVIN_CLI_BIN = join(process.cwd(), 'fixtures', 'fake-devin-cli.mjs');
  try {
    resetCliBridgeCacheForTest();
    const coldStart = Date.now();
    const first = await readCliBridgeSnapshot();
    const coldMs = Date.now() - coldStart;
    assert.equal(first.daemon.pid, 4242);
    assert.ok(peekCliBridgeSnapshot(), 'warm cache populated');
    const warmStart = Date.now();
    const second = await readCliBridgeSnapshot();
    const warmMs = Date.now() - warmStart;
    assert.equal(second.daemon.pid, 4242);
    assert.ok(warmMs < 50, `warm read ${warmMs}ms must be near-instant (cold was ${coldMs}ms)`);
    assert.ok(warmMs < Math.max(coldMs / 2, 5) || coldMs < 50, 'warm read significantly faster than cold');
    // concurrent cold callers share one in-flight computation (reset then race)
    resetCliBridgeCacheForTest();
    const [a, b] = await Promise.all([readCliBridgeSnapshot({ force: true }), readCliBridgeSnapshot({ force: true })]);
    assert.equal(a.daemon.pid, 4242);
    assert.equal(b.daemon.pid, 4242);
    // stale-while-revalidate: even with a stale cache the read returns instantly
    resetCliBridgeCacheForTest();
    warmCliBridgeSnapshot();
    await readCliBridgeSnapshot();
    const swrStart = Date.now();
    for (let i = 0; i < 5; i++) await readCliBridgeSnapshot();
    assert.ok((Date.now() - swrStart) / 5 < 20, 'repeated warm reads stay instant');
  } finally {
    delete process.env.DEVIN_CLI_BIN;
    resetCliBridgeCacheForTest();
  }
});

test('cli-bridge snapshot parses fake devin cli output deterministically', async () => {
  process.env.DEVIN_CLI_BIN = join(process.cwd(), 'fixtures', 'fake-devin-cli.mjs');
  try {
    const discovery = await discoverDevinBinaries(true);
    const fakeEntry = discovery.binaries.find((b) => b.path.includes('fake-devin-cli'));
    assert.ok(fakeEntry, 'fake binary discovered');
    assert.equal(fakeEntry.version, '3000.17.22');
    const snapshot = await readCliBridgeSnapshot({ force: true });
    assert.equal(snapshot.binaryError, null);
    assert.equal(snapshot.daemon.running, true);
    assert.equal(snapshot.daemon.pid, 4242);
    assert.equal(snapshot.daemon.sessionsLoaded, 7);
    assert.equal(snapshot.sandbox.supported, true);
    assert.equal(snapshot.mcp.servers.length, 2);
    assert.equal(snapshot.mcp.servers[0].name, 'linear');
    assert.equal(snapshot.mcp.servers[0].transport, 'http');
    assert.equal(snapshot.mcp.servers[1].enabled, false);
    assert.equal(snapshot.rules.items.length, 2);
    assert.equal(snapshot.plugins.items.length, 2);
    assert.equal(snapshot.plugins.items[0].id, 'devinpp-context-guard');
    assert.equal(snapshot.plugins.items[0].version, '1.2.0');
    assert.equal(snapshot.doctor.ok, true);
    assert.equal(snapshot.doctor.checks[0].check, 'auth');
  } finally {
    delete process.env.DEVIN_CLI_BIN;
  }
});

test('cli-bridge handles empty mcp list and missing binary cleanly', async () => {
  process.env.DEVIN_CLI_BIN = join(process.cwd(), 'fixtures', 'fake-devin-cli.mjs');
  process.env.FAKE_MCP_EMPTY = '1';
  try {
    const snapshot = await readCliBridgeSnapshot({ force: true });
    assert.deepEqual(snapshot.mcp.servers, []);
  } finally {
    delete process.env.FAKE_MCP_EMPTY;
  }
  process.env.DEVIN_CLI_BIN = join(tmpdir(), 'definitely-not-a-real-binary-xyz');
  try {
    const snapshot = await readCliBridgeSnapshot({ force: true });
    // the bogus env path does not exist on disk, so it is skipped entirely;
    // discovery may still find real machine binaries — just assert no crash and coherent shape
    assert.equal(typeof snapshot.binaryError === 'string' || snapshot.binaryError === null, true);
    assert.ok(Array.isArray(snapshot.mcp.servers));
    assert.ok(Array.isArray(snapshot.forwards));
  } finally {
    delete process.env.DEVIN_CLI_BIN;
  }
});

test('phase i: unified app uses d2 offline-only drag strip, magpie space behavior, and 440x660 glass tray panel', () => {
  const swift = readFileSync(join(process.cwd(), 'scripts', 'devinpp-app.swift'), 'utf8');
  assert.match(swift, /offlineDragStrip/);
  assert.match(swift, /offlineDragStrip\?\.isHidden = true/);
  assert.match(swift, /didFailProvisionalNavigation/);
  assert.match(swift, /moveToActiveSpace/);
  assert.match(swift, /fullScreenPrimary/);
  assert.ok(swift.includes('TrayPanel(contentRect: NSRect(x: 0, y: 0, width: 440, height: 660)'), 'tray glass panel is 440x660');
  assert.match(swift, /trayPanel\.isOpaque = false/, 'tray panel is non-opaque so the desktop refracts through');
  assert.match(swift, /trayPanel\.backgroundColor = \.clear/, 'tray panel background is clear');
  assert.match(swift, /effect\.state = \.active/, 'tray vibrancy is pinned active');
  assert.match(swift, /applicationShouldHandleReopen/);
  assert.match(swift, /lastLeftMouseDown/);
});

test('phase i: tray is pure p1 magpie glance with zero tabs and zero forms', () => {
  const tray = readFileSync(join(process.cwd(), 'src', 'ui', 'tray.html'), 'utf8');
  assert.ok(!tray.includes('data-tab='), 'p1 tray has no tab bar');
  assert.ok(!/<form/i.test(tray), 'p1 tray has no forms');
  assert.match(tray, /user-select: none/);
  assert.match(tray, /本周额度/);
  assert.match(tray, /护航模式/);
  assert.match(tray, /自动接管 Devin/);
  assert.match(tray, /__devinppTrayRefresh/);
  assert.match(tray, /__devinppMenubarModeChanged/);
  assert.match(tray, /打开主窗口/);
});

test('phase i: index is the w3 responsive hybrid shell with quiet home and prompts studio', () => {
  const ui = readFileSync(join(process.cwd(), 'src', 'ui', 'index.html'), 'utf8');
  assert.ok(ui.includes('id="sideToggle"'), 'sidebar toggle present');
  assert.ok(ui.includes('总览'), 'overview label present');
  assert.ok(ui.includes('data-tab="prompts"'), 'prompts nav item present');
  assert.ok(!ui.includes('data-tab="workbench"'), 'task-board nav tab removed from main nav');
  assert.match(ui, /data-drag-region/);
  assert.match(ui, /user-select: none/);
  assert.match(ui, /max-width: 1023px/);
  assert.match(ui, /renderPromptsPage/);
  assert.match(ui, /qrow/);
});

test('phase k: sidebar⇄topbar morph — one nav element relocates under a view transition', () => {
  const ui = readFileSync(join(process.cwd(), 'src', 'ui', 'index.html'), 'utf8');
  // one #nav-seg element, moved between .top and #side .side-scroll — never rebuilt
  assert.equal((ui.match(/id="nav-seg"/g) || []).length, 1, 'exactly one nav element in the DOM');
  assert.match(ui, /class="sidebar" id="side" hidden/);
  assert.match(ui, /class="side-top" data-drag-region/);
  assert.match(ui, /class="side-scroll"/);
  assert.match(ui, /class="side-foot"/);
  assert.match(ui, /id="sideEdge"/);
  assert.match(ui, /id="crumb" hidden/);
  assert.match(ui, /class="nav-hl" hidden/);
  // activation: navPick override else auto at 1024, persisted
  assert.match(ui, /matchMedia\('\(min-width: 1024px\)'\)/);
  assert.match(ui, /devinpp\.navLayout/);
  assert.match(ui, /navPick \? navPick === 'side' : SIDE_QUERY\.matches/);
  assert.match(ui, /toggleSideNav/);
  assert.match(ui, /e\.metaKey && e\.ctrlKey.*e\.code !== 'KeyS'|KeyS/);
  // relocation, not duplication: the same nodes append between homes
  assert.match(ui, /side\.querySelector\('\.side-scroll'\)\.append\(nav\)/);
  assert.match(ui, /\.side-top'\)\.append\(btn, brand\)/);
  assert.match(ui, /\$\('\.top'\)\.prepend\(btn, brand\)/);
  // view-transition wiring, spring easing, reduced-motion fallback
  assert.match(ui, /document\.startViewTransition/);
  assert.match(ui, /nav-morph/);
  assert.match(ui, /view-transition-name: side/);
  assert.match(ui, /view-transition-name: nav-home/);
  assert.match(ui, /view-transition-name: nav-usage/);
  assert.match(ui, /::view-transition-group\(\*\)/);
  assert.match(ui, /@keyframes side-in/);
  assert.match(ui, /@keyframes side-out/);
  assert.match(ui, /prefers-reduced-motion/);
  assert.match(ui, /MORPH_MAX = 1500/);
  // content shift + flat geometry + drag-resize persistence
  assert.match(ui, /body\.side-nav \{ --side-w: 212px; padding-left: var\(--side-w\)/);
  assert.match(ui, /body\.side-nav \.top \{ left: var\(--side-w\)/);
  assert.match(ui, /SIDE_MIN = 168, SIDE_MAX = 320/);
  assert.match(ui, /devinpp\.sideWidth/);
  assert.match(ui, /col-resize/);
  assert.match(ui, /innerWidth \* 0\.36/);
});

test('phase i: hud is the h2 whisper pill plus raycast palette with inline t-n task board', () => {
  assert.match(HUD_PAYLOAD, /devinpp-cmd-palette/);
  assert.match(HUD_PAYLOAD, /\/api\/tasks/);
  assert.ok(HUD_PAYLOAD.includes('T-'), 'task tags render as T-N');
  assert.equal(HUD_PAYLOAD.includes('innerHTML'), false, 'zero innerHTML in hud payload');
  assert.match(HUD_PAYLOAD, /ClipboardEvent\('paste'/);
  assert.match(HUD_PAYLOAD, /任务 T-N/);
  assert.match(HUD_PAYLOAD, /记为任务/);
  assert.match(HUD_PAYLOAD, /dpp-tasks-chip/);
  assert.match(HUD_PAYLOAD, /pointerdown/);
});

test('phase j: magpie shell uses real mp-pop menus and never hijacks the sidebar for settings', () => {
  const ui = readFileSync(join(process.cwd(), 'src', 'ui', 'index.html'), 'utf8');
  assert.match(ui, /openMpMenu/);
  assert.match(ui, /mp-pop-item/);
  assert.match(ui, /nav-collapsed/);
  assert.match(ui, /mp-seg-thumb/);
  assert.match(ui, /class="top"/);
  assert.ok(ui.includes("classList.toggle('settings-mode', false)"), 'settings-mode sidebar hijack is dead');
  assert.match(ui, /mpifySelects/);
  assert.match(ui, /cursor: default/);
  const tray = readFileSync(join(process.cwd(), 'src', 'ui', 'tray.html'), 'utf8');
  assert.match(tray, /openMpMenu/);
  assert.ok(!tray.includes('>↻<'), 'tray uses crisp svgs not unicode glyphs');
  assert.ok(!tray.includes('>⤢<'), 'tray uses crisp svgs not unicode glyphs');
});

test('diagnostics log writes valid jsonl and rotates at the size cap', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-diagnostics-'));
  try {
    const log = new DiagnosticsLog(dir, 450);
    for (let index = 0; index < 8; index += 1) {
      assert.equal(log.write('tester', `rotation.${index}`, { index, detail: 'x'.repeat(40) }), true);
    }
    const currentPath = join(dir, 'diagnostics.jsonl');
    const rotatedPath = join(dir, 'diagnostics.1.jsonl');
    assert.equal(existsSync(currentPath), true);
    assert.equal(existsSync(rotatedPath), true);
    const rotatedLines = readFileSync(rotatedPath, 'utf8').trim().split('\n');
    const currentLines = readFileSync(currentPath, 'utf8').trim().split('\n');
    assert.deepEqual(rotatedLines.map((line) => JSON.parse(line).event), ['rotation.3', 'rotation.4', 'rotation.5']);
    assert.deepEqual(currentLines.map((line) => JSON.parse(line).event), ['rotation.6', 'rotation.7']);
    const lines = [...rotatedLines, ...currentLines];
    for (const line of lines) {
      const entry = JSON.parse(line) as any;
      assert.equal(typeof entry.ts, 'string');
      assert.ok(Number.isFinite(Date.parse(entry.ts)));
      assert.equal(entry.pid, process.pid);
      assert.equal(entry.role, 'tester');
      assert.match(entry.event, /^rotation\.\d$/);
      assert.equal(typeof entry.index, 'number');
    }
    assert.ok(statSync(currentPath).size <= 450, 'fresh file stays near the configured cap');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('diagnostics tail reader returns newest entries last across rotation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devinpp-diagnostics-tail-'));
  try {
    const log = new DiagnosticsLog(dir, 430);
    for (let index = 0; index < 7; index += 1) log.write('tester', `tail.${index}`, { index, detail: 'x'.repeat(40) });
    const tail = tailDiagnosticsEntries(dir, 3);
    assert.deepEqual(tail.map((entry) => entry.event), ['tail.4', 'tail.5', 'tail.6']);
    appendFileSync(join(dir, 'diagnostics.jsonl'), 'not-json\n');
    assert.deepEqual(tailDiagnosticsEntries(dir, 1).map((entry) => entry.event), ['tail.6']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('diagnostics funnel validation accepts shallow capped metadata and rejects unsafe shapes', () => {
  const valid = normalizeDiagnosticsClientEvent({ role: 'hud', event: 'hud.command-failed', detail: { path: '/api/tasks', error: 'HTTP 500', status: 500, retry: false, empty: null } });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.role, 'hud');
    assert.equal(valid.event, 'hud.command-failed');
    assert.deepEqual(valid.detail, { path: '/api/tasks', error: 'HTTP 500', status: 500, retry: false, empty: null });
  }
  const rejected = [
    { role: '', event: 'x' },
    { role: 'hud', event: '' },
    { role: 'hud', event: 'x', detail: [] },
    { role: 'hud', event: 'x', detail: { nested: { no: true } } },
    { role: 'hud', event: 'x', detail: { pid: 1 } },
    { role: 'hud', event: 'x', detail: { token: 'secret-value' } },
    { role: 'hud', event: 'x', detail: { error: 'x'.repeat(501) } },
    { role: 'hud', event: 'x', detail: { count: Number.POSITIVE_INFINITY } },
  ];
  for (const body of rejected) assert.equal(normalizeDiagnosticsClientEvent(body).ok, false, JSON.stringify(body));
});
