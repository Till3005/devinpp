#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { emitKeypressEvents } from 'node:readline';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { AcpClient } from './acp-client.ts';
import { serve } from './serve.ts';
import { launchDesktop } from './desktop.ts';
import { addQueueItem, cancelQueueItems, connectAuthed, interruptActiveTurn, nextDispatchableQueueItem, readQueue, recoveryPrompt, releaseSessionOwnership, updateQueueItem, withTimeout, assertPromptCompleted } from './actions.ts';
import { detectAlerts, detectCooldown } from './detectors.ts';
import { normalizeRpcLine, stoppedStats, usageFrom, type NormalizedEvent } from './events.ts';
import { appendEvent, readEvents, replayTranscript } from './ledger.ts';
import { installedPluginIds, pluginCatalog, runDevinPlugins } from './plugins.ts';
import { applyPolicy, DEFAULT_POLICY, loadPolicy, savePolicy } from './policy.ts';
import { MiddlewareHost } from './middleware.ts';
import { installService, restartService, serviceStatus, uninstallService } from './service.ts';
import { compactStatePath, compactionFailed, compactionTerminal, readCompactState, shouldAutoCompact, usageFingerprint, writeCompactState } from './context-guard.ts';
import { readProbeState, runRateLimitProbeExclusive } from './probe.ts';
import { parseResetAtFromText } from './reset-time.ts';
import { loadFeatures, saveFeatures } from './features.ts';
import { readSessionPriorities, sessionPriority, setSessionPriority } from './priority.ts';
import { readSessionTranscript, searchSessions } from './history.ts';
import { readLocalAnalytics } from './analytics.ts';
import { renderTranscriptMarkdown } from './export.ts';
import { findModelCatalogEntry, readModelCatalog } from './model-catalog.ts';

process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE') process.exit(0);
  throw error;
});

const args = process.argv.slice(2);
const cmd = args[0];
const verbose = args.includes('--verbose');
const cwd = process.cwd();
const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version as string;

const OFFICIAL_COMPACTION_THRESHOLD = 180_000;

function devinUserConfigPath() {
  return join(homedir(), '.config', 'devin', 'config.json');
}

function readDevinUserConfig() {
  try {
    return JSON.parse(readFileSync(devinUserConfigPath(), 'utf8'));
  } catch {
    return { version: 1 };
  }
}

function configureOfficialRuntime(bin: string) {
  const configPath = devinUserConfigPath();
  const config = readDevinUserConfig();
  const agent = { ...(config.agent ?? {}), compaction_threshold_tokens: OFFICIAL_COMPACTION_THRESHOLD };
  const next = { ...config, agent };
  mkdirSync(dirname(configPath), { recursive: true });
  const tmp = `${configPath}.devinpp-tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  renameSync(tmp, configPath);

  const daemonProbe = spawnSync(bin, ['daemon', 'status'], { encoding: 'utf8', timeout: 8000 });
  const features = loadFeatures();
  if (daemonProbe.status === 0) {
    features.officialDaemon = true;
    saveFeatures(features);
  }
  return { compactionThreshold: OFFICIAL_COMPACTION_THRESHOLD, officialDaemon: daemonProbe.status === 0 };
}

function flag(name: string) {
  const prefix = `--${name}=`;
  return args.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}

function printUsage() {
  console.log(`devinpp ${VERSION} — local rescue plane for Devin ACP sessions

usage:
  devinpp doctor
  devinpp proofs
  devinpp setup [--no-launcher]
  devinpp replay <transcript.jsonl> [--stats] [--alerts]
  devinpp stats <ledger.jsonl>
  devinpp search <query...> [--limit=20] [--role=user|assistant] [--project=TEXT] [--json]
  devinpp export <sessionId> [--format=md|json] [--out=PATH]
  devinpp analytics [--projects|--tools|--subagents|--storage|--json]
  devinpp watch-fixture <transcript.jsonl>
  devinpp new [--cwd=DIR]
  devinpp list [--cwd=DIR]
  devinpp log <sessionId> [--cwd=DIR] [--out=.devinpp/ledger.jsonl] [--force]
  devinpp watch <sessionId> [--cwd=DIR] [--out=.devinpp/ledger.jsonl] [--auto-queue|--auto-rescue] [--compact-threshold=0.7] [--force]
  devinpp rescue <sessionId> [--cwd=DIR] [--yes] [--reason=TEXT] [--force]
  devinpp compact <sessionId> [--cwd=DIR] [--yes] [--force]
  devinpp interrupt <sessionId> [--cwd=DIR] [--yes]
  devinpp probe [--yes] [--cwd=DIR]
  devinpp queue add <sessionId> <text...>
  devinpp queue list [--queue=.devinpp/queue.json]
  devinpp queue cancel (--id=QUEUE_ID|--session=SESSION_ID|--all) [--queue=.devinpp/queue.json]
  devinpp queue dispatch <sessionId> [--cwd=DIR] [--yes] [--force]
  devinpp smoke [--cwd=DIR] [--yes]
  devinpp policy [--mode=off|warn|enforce]
  devinpp remote status
  devinpp remote enable [--mode=tailscale|lan] [--host=IP] [--port=3427]
  devinpp remote disable
  devinpp remote pair [--scopes=read,steer,create,approve] [--label=Phone]
  devinpp remote devices
  devinpp remote revoke <id|--all>
  devinpp serve
  devinpp service install|restart|uninstall|status
  devinpp tui [--once] [--port=3426]
  devinpp desktop
  devinpp install-launcher
  devinpp install-menubar
  devinpp plugins list
  devinpp plugins catalog
  devinpp plugins install <id> [--yes] [--personal]

offline commands are fixture-safe. list/log/rescue/queue dispatch connect to real devin acp.
--force takes ownership away from another local Desktop/ACP process; use only for rescue.`);
}

function summarize(events: NormalizedEvent[]) {
  const usageEvents = events.filter((e) => e.type === 'usage');
  const seenUsage = new Set<string>();
  const usages = usageEvents.map(usageFrom).filter((usage, index) => {
    const key = `${usageEvents[index].at}|${usage.used}|${usage.inputTokens}|${usage.outputTokens}`;
    if (seenUsage.has(key)) return false;
    seenUsage.add(key);
    return true;
  });
  const stops = events.filter((e) => e.type === 'agent_stopped').map(stoppedStats);
  const lastUsage = usages.at(-1);
  const lastStop = stops.at(-1);
  const cached = lastUsage?.cachedReadTokens ?? lastStop?.cachedInputTokens;
  console.log(`events: ${events.length}`);
  if (lastUsage) console.log(`ctx: ${lastUsage.used}/${lastUsage.size} · in ${lastUsage.inputTokens} · out ${lastUsage.outputTokens} · cache ${cached ?? 0}`);
  if (lastStop) console.log(`last turn: ${lastStop.modelLabel ?? 'unknown model'} · TTFT ${lastStop.ttftMs}ms · TPS ${lastStop.tokensPerSec} · tools ${lastStop.toolCalls} · files ${lastStop.filesChanged} · commands ${lastStop.commandsRun} · cause ${lastStop.cause}`);
  console.log(`turns stopped: ${stops.length} · usage updates: ${usages.length}`);
}

function printAlerts(events: NormalizedEvent[]) {
  const alerts = detectAlerts(events);
  if (!alerts.length) console.log('alerts: none');
  for (const a of alerts) console.log(`${a.severity}\t${a.kind}\t${a.message}`);
}

function commandExists(command: string) {
  if (command.includes('/')) return existsSync(command);
  return spawnSync('sh', ['-lc', 'command -v -- "$1"', 'sh', command], { stdio: 'ignore' }).status === 0;
}

function firstDevinBin() {
  const candidates = [process.env.DEVIN_BIN, 'devin', '/Applications/Devin.app/Contents/Resources/app/extensions/windsurf/devin/bin/devin'].filter(Boolean) as string[];
  return candidates.find(commandExists);
}

async function urlReachable(url: string, timeoutMs = 1200) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (res.ok) return true;
    } catch {}
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return false;
}

function makeEventLogger(out: string, middleware?: MiddlewareHost, sessionId?: string) {
  return (message: any) => {
    const event = normalizeRpcLine(JSON.stringify(message));
    if (event) {
      appendEvent(out, event);
      middleware?.emitEvent(event, sessionId, 'ledger');
    }
  };
}

async function loadSession(client: AcpClient, sessionId: string, sessionCwd: string) {
  try {
    if (args.includes('--force')) {
      await withTimeout(client.closeSession(sessionId, { force: true }), 10_000, 'session/close timed out').catch(() => null);
    }
    return await withTimeout(client.sessionLoad(sessionId, sessionCwd, []), 20_000, 'session/load timed out');
  } catch (e) {
    if (!args.includes('--force') && e instanceof Error && e.message.includes('already open in another process')) {
      throw new Error(`${e.message}; rerun with --force to take ownership of the session`);
    }
    throw e;
  }
}

async function waitForCompaction(client: AcpClient, sessionId: string, timeoutMs = 60_000) {
  return await new Promise<any>((resolve, reject) => {
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      off();
      fn();
    };
    const off = client.tap((method, params) => {
      if (method !== '_cognition.ai/compaction' || params?.sessionId !== sessionId || !compactionTerminal(params)) return;
      finish(() => resolve(params));
    });
    const timer = setTimeout(() => finish(() => reject(new Error('timed out waiting for compaction completion event'))), timeoutMs);
  });
}

async function daemonJson(path: string, method = 'GET', body?: any) {
  const port = Number(process.env.DEVINPP_PORT ?? 3426);
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as any)?.error ?? `daemon returned ${response.status}`);
  return data as any;
}

async function main() {
  if (cmd === 'version' || cmd === '--version' || cmd === '-v') return console.log(VERSION);
  if (!cmd || cmd === 'help' || cmd === '--help') return printUsage();
  const middleware = new MiddlewareHost();
  await middleware.load();

  if (cmd === 'serve') return serve();

  if (cmd === 'remote') {
    const sub = args[1] ?? 'status';
    if (sub === 'status') {
      const status = await daemonJson('/api/remote/status');
      console.log(`remote: ${status.running ? `running at ${status.url}` : status.config.enabled ? `enabled but not running${status.error ? ` (${status.error})` : ''}` : 'disabled'}`);
      console.log(`bind: mode=${status.config.bindMode} host=${status.config.host ?? 'auto'} port=${status.config.port}`);
      console.log(`devices: ${status.devices.length} paired (${status.devices.filter((d: any) => !d.revoked).length} active)`);
      for (const candidate of status.interfaces) console.log(`interface: ${candidate.interfaceName}\t${candidate.address}\t${candidate.kind}`);
      return;
    }
    if (sub === 'enable' || sub === 'disable') {
      const patch: any = { enabled: sub === 'enable' };
      if (sub === 'enable') {
        if (flag('mode')) patch.bindMode = flag('mode');
        if (flag('host')) patch.host = flag('host');
        if (flag('port')) patch.port = Number(flag('port'));
      }
      const status = await daemonJson('/api/remote/config', 'POST', patch);
      console.log(sub === 'enable'
        ? status.running ? `remote bridge enabled: ${status.url}` : `remote bridge saved but not running${status.error ? `: ${status.error}` : ''}`
        : 'remote bridge disabled');
      return;
    }
    if (sub === 'pair') {
      const scopes = flag('scopes')?.split(',').map((scope) => scope.trim()).filter(Boolean);
      const result = await daemonJson('/api/remote/pair', 'POST', { scopes, label: flag('label') ?? 'Mobile device' });
      const offer = result.offer;
      process.stdout.write(offer.qrTerminal);
      console.log(`pair url: ${offer.pairUrl}`);
      console.log(`scopes: ${offer.scopes.join(',')}`);
      console.log(`expires: ${offer.expiresAt}`);
      return;
    }
    if (sub === 'devices') {
      const status = await daemonJson('/api/remote/status');
      if (!status.devices.length) console.log('no paired devices');
      for (const device of status.devices) console.log(`${device.id}\t${device.revoked ? 'revoked' : 'active'}\t${device.name}\tscopes=${device.scopes.join(',')}\tlast=${device.lastSeenAt ?? 'never'}${device.lastIp ? ` from ${device.lastIp}` : ''}`);
      return;
    }
    if (sub === 'revoke') {
      const target = args[2];
      if (!target) throw new Error('usage: devinpp remote revoke <id|--all>');
      const result = await daemonJson('/api/remote/revoke', 'POST', target === '--all' ? { all: true } : { id: target });
      console.log(`revoked: ${result.revoked}`);
      return;
    }
    throw new Error('usage: devinpp remote status|enable|disable|pair|devices|revoke');
  }

  if (cmd === 'service') {
    const sub = args[1];
    if (sub === 'install') {
      const installed = installService();
      console.log(`installed ${installed.label}: ${installed.path}`);
      return;
    }
    if (sub === 'restart') {
      const installed = restartService();
      console.log(`restarted ${installed.label}`);
      return;
    }
    if (sub === 'uninstall') {
      const removed = uninstallService();
      console.log(`uninstalled ${removed.label}: ${removed.path}`);
      return;
    }
    if (sub === 'status') {
      const status = serviceStatus();
      console.log(`${status.label}: installed=${status.installed} running=${status.running} path=${status.path}`);
      return;
    }
    throw new Error('usage: service install|restart|uninstall|status');
  }

  if (cmd === 'desktop') {
    const inst = await launchDesktop(Number(flag('port') ?? 9222));
    console.log(`Devin Desktop running with CDP on port ${inst.port} (pid ${inst.pid})`);
    console.log('start the daemon (devinpp serve) and the HUD will inject automatically');
    return;
  }

  if (cmd === 'install-launcher') {
    const script = new URL('../scripts/install-devinpp-launcher.sh', import.meta.url).pathname;
    const result = spawnSync('sh', [script], { stdio: 'inherit' });
    if (result.status !== 0) throw new Error('launcher installation failed');
    console.log('launcher uses the generated Devin++ hex-plus icon; original Devin.app is untouched');
    return;
  }

  if (cmd === 'install-menubar') {
    const script = new URL('../scripts/install-devinpp-menubar.sh', import.meta.url).pathname;
    const result = spawnSync('sh', [script], { stdio: 'inherit' });
    if (result.status !== 0) throw new Error('menu bar installation failed');
    return;
  }

  if (cmd === 'policy') {
    const policy = loadPolicy();
    const mode = flag('mode');
    if (mode) {
      if (!['off', 'warn', 'enforce'].includes(mode)) throw new Error(`unknown mode ${mode}`);
      policy.mode = mode as typeof policy.mode;
      savePolicy(policy);
      console.log(`cost-guard mode set to ${mode}`);
      return;
    }
    console.log(JSON.stringify({ ...policy, defaults: DEFAULT_POLICY }, null, 2));
    return;
  }


  if (cmd === 'tui') {
    const port = Number(flag('port') ?? 3426);
    const base = `http://127.0.0.1:${port}`;
    async function snapshot() {
      const [state, usage, cloud, queue] = await Promise.all([
        fetch(`${base}/api/state`).then((r) => r.json()),
        fetch(`${base}/api/usage`).then((r) => r.json()).catch(() => null),
        fetch(`${base}/api/cloud`).then((r) => r.json()).catch(() => null),
        fetch(`${base}/api/queue`).then((r) => r.json()).catch(() => ({ items: [] })),
      ]);
      return { state, usage, cloud, queue };
    }
    function render(data: any) {
      const locals = data.state.locals ?? [];
      const counts: Record<string, number> = { waiting_question: 0, waiting_permission: 0, needs_rescue: 0, working: 0, possibly_active: 0, at_risk: 0, idle: 0, unknown: 0 };
      for (const l of locals) counts[l.assessment?.status ?? 'unknown'] = (counts[l.assessment?.status ?? 'unknown'] ?? 0) + 1;
      const pendingInteractions = (data.state.pendingInteractions ?? []).length;
      const activeTurns = (data.state.activeTurns ?? []).length;
      const lines = [
        `Devin++ TUI · ${new Date().toLocaleTimeString()} · q 退出 · r 刷新`,
        `等答 ${counts.waiting_question} · 等权 ${counts.waiting_permission} · 要救 ${counts.needs_rescue} · 运行 ${counts.working + counts.possibly_active} · 风险 ${counts.at_risk} · 空闲 ${counts.idle} · 待交互 ${pendingInteractions} · 活跃回合 ${activeTurns}`,
      ];
      if (data.cloud?.quota) lines.push(`云端周额度 ${data.cloud.quota.weekly_percentage}% · 今日 ${data.cloud.quota.daily_percentage}% · 同步 ${data.cloud.at?.slice(11, 19) ?? '—'}`);
      for (const risk of data.state.globalRisks ?? []) lines.push(`${risk.severity}: ${risk.message}`);
      lines.push('');
      for (const l of locals.slice(0, 12)) {
        const a = l.assessment ?? {};
        const project = String(l.working_directory ?? '').split('/').filter(Boolean).at(-1) ?? '-';
        const tool = l.liveHook?.toolName ? ` · ${l.liveHook.toolName}` : '';
        lines.push(`${String(a.status ?? 'unknown').padEnd(18)} ${String(l.id).padEnd(20)} ${project.padEnd(14)} ${String((a.label ?? '') + tool).padEnd(18)} ${l.model ?? 'model?'} ${l.tokens ? Math.round(l.tokens / 1000) + 'k峰值前文' : ''}`);
      }
      const pending = (data.queue.items ?? []).filter((q: any) => q.state === 'pending');
      lines.push('', `队列 pending ${pending.length}${pending.length ? ' · 下一个: ' + pending[0].sessionId : ''}`);
      const observed = (data.usage?.sessions ?? []).reduce((n: number, x: any) => n + (x.turns ?? 0), 0);
      lines.push(`观测完成轮次 ${observed} · 数据源 daemon ledger`);
      return lines.join('\n');
    }
    async function draw() {
      try {
        const data = await snapshot();
        if (!args.includes('--once') && process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[H');
        console.log(render(data));
      } catch (e) {
        console.log(`Devin++ TUI · daemon 断开 (${e instanceof Error ? e.message : String(e)})`);
      }
    }
    if (args.includes('--once') || !process.stdout.isTTY) {
      await draw();
      return;
    }
    emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('keypress', (_str, key) => {
      if (key?.name === 'q' || (key?.ctrl && key?.name === 'c')) {
        process.stdout.write('\x1b[2J\x1b[H');
        process.exit(0);
      }
      if (key?.name === 'r') void draw();
    });
    await draw();
    setInterval(() => void draw(), 2000);
    return;
  }

  if (cmd === 'proofs') {
    const res = await fetch(`http://127.0.0.1:${process.env.DEVINPP_PORT ?? 3426}/api/proofs`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`proofs API failed: ${res.status}`);
    const data: any = await res.json();
    for (const item of data.items ?? []) console.log(`${String(item.status).padEnd(7)} ${item.title.padEnd(24)} ${item.evidence}`);
    return;
  }

  if (cmd === 'doctor') {
    const bin = firstDevinBin();
    const service = serviceStatus();
    const rows: Array<[string, string, string]> = [];
    const add = (status: string, name: string, detail: string) => rows.push([status, name, detail]);
    const nodeMajor = Number(process.versions.node.split('.')[0]);
    add(nodeMajor >= 24 ? 'ok' : 'missing', 'Node.js', `${process.version}${nodeMajor >= 24 ? '' : '；需要 >= 24'}`);
    add(bin ? 'ok' : 'missing', 'Devin CLI', bin || '未找到；安装 Devin Desktop 或设置 DEVIN_BIN');
    if (bin) {
      const plugins = spawnSync(bin, ['plugins', 'list'], { encoding: 'utf8', timeout: 8000 });
      add(plugins.status === 0 && plugins.stdout.includes('devinpp-context-guard') ? 'ok' : 'warn', 'context-guard 官方插件', plugins.status === 0 && plugins.stdout.includes('devinpp-context-guard') ? '已安装' : '未确认；运行 devinpp setup');
      const rule = spawnSync(bin, ['rules', 'show', 'context-pressure'], { encoding: 'utf8', timeout: 8000 });
      add(rule.status === 0 ? 'ok' : 'warn', 'context-pressure 全局规则', rule.status === 0 ? '官方 rule loader 可读' : '未加载；运行 devinpp setup');
      const officialConfig = readDevinUserConfig();
      add(officialConfig?.agent?.compaction_threshold_tokens === OFFICIAL_COMPACTION_THRESHOLD ? 'ok' : 'warn', '官方压缩阈值', officialConfig?.agent?.compaction_threshold_tokens === OFFICIAL_COMPACTION_THRESHOLD ? `${OFFICIAL_COMPACTION_THRESHOLD} tokens` : '未配置；运行 devinpp setup');
      add(loadFeatures().officialDaemon ? 'ok' : 'warn', '官方后台 daemon', loadFeatures().officialDaemon ? 'ACP 使用 --process-model daemon' : '未启用；运行 devinpp setup');
    }
    add(service.installed ? 'ok' : 'missing', 'daemon launchd', service.installed ? `installed running=${service.running}` : '未安装；运行 devinpp service install 或 devinpp setup');
    add(service.running ? 'ok' : 'warn', 'daemon 运行', service.running ? 'launchd 已启动' : '已安装但未运行');
    add(await urlReachable('http://127.0.0.1:3426/api/state') ? 'ok' : 'warn', 'Web 控制台', 'http://127.0.0.1:3426');
    add(await urlReachable('http://127.0.0.1:9222/json/version') ? 'ok' : 'warn', 'Desktop CDP', '9222 不可达时用 devinpp desktop 启动');
    add(existsSync('/Applications/Devin++.app/Contents/MacOS/Devin++') ? 'ok' : 'warn', 'Devin++ 启动器', existsSync('/Applications/Devin++.app/Contents/MacOS/Devin++') ? '原生 launcher 已安装' : '未安装；运行 devinpp install-launcher');
    add(existsSync('/Applications/Devin++ Menu.app/Contents/MacOS/Devin++ Menu') ? 'ok' : 'warn', 'Devin++ 菜单栏应用', existsSync('/Applications/Devin++ Menu.app/Contents/MacOS/Devin++ Menu') ? '原生菜单栏应用已安装' : '未安装；运行 devinpp install-menubar');
    add(existsSync(`${process.env.HOME}/Library/Application Support/xbar/plugins/devinpp-menubar.1m.sh`) ? 'ok' : 'warn', 'xbar 菜单栏', '可选组件');
    add(existsSync('/Applications/Devin.app/Contents/Resources/app/.devin-zh-patched') ? 'ok' : 'warn', '中文语言补丁', existsSync('/Applications/Devin.app/Contents/Resources/app/.devin-zh-patched') ? '已应用；OTA 后需重跑 devin-desktop-zh' : '未应用；可选组件');
    console.log(`devinpp doctor · v${VERSION}`);
    for (const [status, name, detail] of rows) console.log(`${status.padEnd(7)} ${name.padEnd(24)} ${detail}`);
    const missing = rows.some(([status, name]) => status === 'missing' && ['Node.js', 'Devin CLI'].includes(name));
    if (missing) process.exitCode = 1;
    return;
  }

  if (cmd === 'setup') {
    const installed = installService();
    console.log(`daemon service: ${installed.label}`);
    const contextScript = new URL('../scripts/install-context-guard-plugin.sh', import.meta.url).pathname;
    const context = spawnSync('sh', [contextScript], { encoding: 'utf8' });
    process.stdout.write(context.stdout);
    process.stderr.write(context.stderr);
    if (context.status !== 0) throw new Error('context-guard plugin setup failed');
    const bin = firstDevinBin();
    if (bin) {
      const official = configureOfficialRuntime(bin);
      console.log(`official runtime: compaction_threshold_tokens=${official.compactionThreshold}; officialDaemon=${official.officialDaemon}`);
    }
    if (!args.includes('--no-launcher')) {
      const launcherScript = new URL('../scripts/install-devinpp-launcher.sh', import.meta.url).pathname;
      const launcher = spawnSync('sh', [launcherScript], { encoding: 'utf8' });
      process.stdout.write(launcher.stdout);
      process.stderr.write(launcher.stderr);
      if (launcher.status !== 0) throw new Error('launcher setup failed');
    }
    const cliScript = new URL('../scripts/install-devinpp-cli.sh', import.meta.url).pathname;
    const cli = spawnSync('sh', [cliScript], { encoding: 'utf8' });
    process.stdout.write(cli.stdout);
    process.stderr.write(cli.stderr);
    if (cli.status !== 0) throw new Error('devinpp CLI shim setup failed');
    console.log('setup complete; run `devinpp doctor` for verification');
    return;
  }

  if (cmd === 'search') {
    const query = args.slice(1).filter((arg) => !arg.startsWith('--')).join(' ');
    if (!query) throw new Error('usage: search <query...> [--limit=20] [--role=user|assistant] [--project=TEXT] [--json]');
    const role = flag('role');
    const dbPath = join(homedir(), '.local', 'share', 'devin', 'cli', 'sessions.db');
    const result = searchSessions(dbPath, query, {
      limit: Number(flag('limit') ?? 20),
      role: role === 'user' || role === 'assistant' ? role : undefined,
      project: flag('project'),
    });
    if (args.includes('--json')) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    console.log(`search mode ${result.mode} · ${result.hits.length} hits`);
    for (const hit of result.hits) console.log(`${hit.sessionId}:${hit.nodeId} ${hit.role} ${new Date(hit.createdAt * 1000).toISOString()}\n  ${hit.snippet}`);
    return;
  }

  if (cmd === 'export') {
    const sessionId = args[1];
    if (!sessionId) throw new Error('usage: export <sessionId> [--format=md|json] [--out=PATH]');
    const dbPath = join(homedir(), '.local', 'share', 'devin', 'cli', 'sessions.db');
    const transcript = readSessionTranscript(dbPath, sessionId, { limit: 500, includeThinking: true });
    if (!transcript) throw new Error(`session transcript not found: ${sessionId}`);
    const format = flag('format') ?? 'md';
    if (!['md', 'json'].includes(format)) throw new Error(`unknown export format ${format}`);
    const output = format === 'md' ? renderTranscriptMarkdown(transcript) : JSON.stringify(transcript, null, 2) + '\n';
    const out = flag('out');
    if (out) {
      writeFileSync(out, output);
      console.log(out);
    } else {
      process.stdout.write(output);
    }
    return;
  }

  if (cmd === 'analytics') {
    const dbPath = join(homedir(), '.local', 'share', 'devin', 'cli', 'sessions.db');
    const report = readLocalAnalytics(dbPath, { includeSessionBytes: !args.includes('--fast') });
    if (args.includes('--json')) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    const showAll = !['--projects', '--tools', '--subagents', '--storage'].some((name) => args.includes(name));
    if (showAll || args.includes('--projects')) {
      console.log('projects:');
      for (const row of report.projects.slice(0, 12)) console.log(`  ${row.project} · sessions ${row.sessions} · turns ${row.turns} · input ${row.inputTokens} · cache ${row.cacheReadTokens} · subagents ${row.subagents}`);
    }
    if (showAll || args.includes('--tools')) {
      console.log('tools:');
      for (const row of report.tools) console.log(`  ${row.kind} · total ${row.total} · completed ${row.completed} · failed ${row.failed} · running ${row.running}`);
    }
    if (showAll || args.includes('--subagents')) console.log(`subagents: total ${report.subagents.total} · sessions ${report.subagents.sessionsWithSubagents} · activeRecent ${report.subagents.activeRecent}`);
    if (showAll || args.includes('--storage')) {
      const gb = (n: number) => (n / 1e9).toFixed(2);
      console.log(`storage: db ${gb(report.storage.dbBytes)}GB · wal ${gb(report.storage.walBytes)}GB · logs ${gb(report.storage.logsBytes)}GB · summaries ${gb(report.storage.summariesBytes)}GB`);
      for (const row of report.storage.largestSessions.slice(0, 8)) console.log(`  ${row.sessionId} · ${(row.bytes / 1e6).toFixed(1)}MB · nodes ${row.nodes}`);
      for (const advice of report.storage.advice) console.log(`  advice: ${advice}`);
    }
    return;
  }

  if (cmd === 'replay') {
    const file = args[1];
    if (!file) throw new Error('usage: replay <transcript.jsonl>');
    const events = replayTranscript(file);
    if (args.includes('--alerts')) printAlerts(events);
    else summarize(events);
    return;
  }

  if (cmd === 'watch-fixture') {
    const file = args[1];
    if (!file) throw new Error('usage: watch-fixture <transcript.jsonl>');
    printAlerts(replayTranscript(file));
    return;
  }

  if (cmd === 'stats') {
    const file = args[1];
    if (!file) throw new Error('usage: stats <ledger.jsonl>');
    summarize(readEvents(file));
    return;
  }

  if (cmd === 'queue') {
    const queuePath = flag('queue') ?? '.devinpp/queue.json';
    const sub = args[1];
    if (sub === 'add') {
      const sessionId = args[2];
      const text = args.slice(3).filter((arg) => !arg.startsWith('--queue=')).join(' ');
      if (!sessionId || !text) throw new Error('usage: queue add <sessionId> <text...>');
      const item = addQueueItem(queuePath, sessionId, text, undefined, sessionPriority(sessionId), 'cli');
      console.log(`queued ${item.id} for ${sessionId}`);
      return;
    }
    if (sub === 'list') {
      for (const item of readQueue(queuePath)) console.log(`${item.state}\t${item.id}\t${item.sessionId}\t${item.text}`);
      return;
    }
    if (sub === 'cancel') {
      const selector = flag('id') ? { id: flag('id') } : flag('session') ? { sessionId: flag('session') } : args.includes('--all') ? { all: true } : null;
      if (!selector) throw new Error('usage: queue cancel (--id=QUEUE_ID|--session=SESSION_ID|--all)');
      const cancelled = cancelQueueItems(queuePath, selector);
      if (!cancelled.length) {
        console.log('no matching pending queue item');
        return;
      }
      for (const item of cancelled) console.log(`cancelled ${item.id} for ${item.sessionId}`);
      return;
    }
    if (sub === 'dispatch') {
      const sessionId = args[2];
      if (!sessionId) throw new Error('usage: queue dispatch <sessionId> [--yes]');
      const pending = readQueue(queuePath).filter((q) => q.sessionId === sessionId && q.state === 'pending');
      const item = nextDispatchableQueueItem(pending);
      if (!item) {
        const future = pending.filter((q) => q.dueAt).sort((a, b) => Date.parse(a.dueAt!) - Date.parse(b.dueAt!))[0];
        if (future) console.log(`queue item ${future.id} is not due until ${future.dueAt}; refusing to spend a rescue prompt before the cooldown reset`);
        else console.log('no pending queue item');
        return;
      }
      if (!args.includes('--yes')) {
        console.log(`dry run: would send ${item.id} to ${sessionId}: ${item.text}`);
        console.log('rerun with --yes to execute');
        return;
      }
      const out = flag('out') ?? `.devinpp/${sessionId}.jsonl`;
      const client = await connectAuthed({ bin: flag('bin'), auth: flag('auth'), onMessage: makeEventLogger(out, middleware, sessionId) });
      let promptSent = false;
      try {
        const loaded = await loadSession(client, sessionId, flag('cwd') ?? cwd);
        const appliedPolicy = await applyPolicy(client, sessionId, loaded, loadPolicy(), { catalogBin: flag('bin') });
        const current = readQueue(queuePath).find((q) => q.id === item.id);
        if (current?.state !== 'pending') {
          console.log(`cancelled ${item.id}: no rescue prompt sent`);
          return;
        }
        const promptInput = await middleware.beforePrompt({ sessionId, text: item.text }, 'queue-dispatch');
        const afterMiddleware = readQueue(queuePath).find((q) => q.id === item.id);
        if (afterMiddleware?.state !== 'pending') {
          console.log(`cancelled ${item.id}: no rescue prompt sent`);
          return;
        }
        promptSent = true;
        updateQueueItem(queuePath, item.id, { promptStartedAt: new Date().toISOString() });
        const res = assertPromptCompleted(await client.prompt(sessionId, promptInput.text), 'queue dispatch');
        middleware.emitResponse(res, sessionId, 'queue-dispatch');
        updateQueueItem(queuePath, item.id, {
          state: 'sent',
          sentAt: new Date().toISOString(),
          proof: {
            stopReason: String(res.stopReason ?? ''),
            outputTokens: Number(res.usage?.outputTokens ?? 0),
            totalTokens: Number(res.usage?.totalTokens ?? 0),
            ...(appliedPolicy.model ? { model: appliedPolicy.model } : {}),
            ...(appliedPolicy.speed ? { speed: appliedPolicy.speed } : {}),
          },
        });
        console.log(`sent ${item.id}: stop=${res.stopReason} tokens=${res.usage?.totalTokens ?? '?'}`);
      } catch (e) {
        const latest = readQueue(queuePath).find((q) => q.id === item.id);
        const message = e instanceof Error ? e.message : String(e);
        if (latest?.state === 'cancelled') {
          if (promptSent) {
            updateQueueItem(queuePath, item.id, { state: 'failed', failedAt: new Date().toISOString(), attempts: (item.attempts ?? 0) + 1, error: message.slice(0, 500) });
            console.log(`cancelled ${item.id}: rescue prompt had already been sent and failed`);
          } else {
            console.log(`cancelled ${item.id}: no rescue prompt sent`);
          }
          return;
        }
        if (/cooldown|rate limit|429|model_cooldown/i.test(message)) {
          const resetAt = parseResetAtFromText(message);
          updateQueueItem(queuePath, item.id, { dueAt: resetAt ?? new Date(Date.now() + 5 * 60_000).toISOString(), attempts: (item.attempts ?? 0) + 1, error: message.slice(0, 500), promptStartedAt: undefined });
        } else {
          updateQueueItem(queuePath, item.id, { state: 'failed', failedAt: new Date().toISOString(), error: message });
        }
        throw e;
      } finally {
        client.dispose();
      }
      return;
    }
    throw new Error('usage: queue add|list|cancel|dispatch');
  }

  if (cmd === 'priority') {
    const id = args[1];
    if (!id) {
      const priorities = readSessionPriorities();
      for (const [sessionId, priority] of Object.entries(priorities)) console.log(`${priority}\t${sessionId}`);
      return;
    }
    if (args[2] == null) {
      console.log(sessionPriority(id));
      return;
    }
    const priority = setSessionPriority(id, args[2]);
    console.log(`${id} priority=${priority}`);
    return;
  }

  if (cmd === 'probe') {
    const ledgerDir = process.env.DEVINPP_LEDGER_DIR ?? '.devinpp';
    if (!args.includes('--yes')) {
      console.log('dry run: probe sends one minimal free-model prompt (OK) through a fixed probe session');
      console.log('rerun with --yes to execute');
      const prior = readProbeState(ledgerDir);
      if (prior.state) console.log(`last probe: ${prior.state} at ${prior.at ?? 'unknown'}${prior.resetAt ? ` resetAt=${prior.resetAt}` : ''}`);
      return;
    }
    const probe = await runRateLimitProbeExclusive({ ledgerDir, cwd: flag('cwd') ?? cwd, bin: flag('bin') });
    console.log(`probe ${probe.state}: session=${probe.sessionId ?? 'unknown'}${probe.resetAt ? ` resetAt=${probe.resetAt}` : ''}${probe.error ? ` error=${probe.error}` : ''}`);
    return;
  }

  if (cmd === 'interrupt') {
    const sessionId = args[1];
    if (!sessionId) throw new Error('usage: interrupt <sessionId> [--yes]');
    if (!args.includes('--yes')) {
      console.log(`dry run: would load ${sessionId} through the official daemon and send session/cancel`);
      console.log('this is a best-effort stop for future generation; already consumed tokens are not refunded');
      console.log('rerun with --yes to execute');
      return;
    }
    await interruptActiveTurn(sessionId, { bin: flag('bin'), auth: flag('auth'), cwd: flag('cwd') });
    console.log(`interrupt sent for ${sessionId}; cancellation is best-effort and does not refund consumed tokens`);
    return;
  }

  if (cmd === 'compact') {
    const sessionId = args[1];
    if (!sessionId) throw new Error('usage: compact <sessionId> [--yes]');
    if (!args.includes('--yes')) {
      console.log(`dry run: would load ${sessionId} and send the official /compact command`);
      console.log('rerun with --yes to execute; compaction may use the session model');
      return;
    }
    const out = flag('out') ?? `.devinpp/${sessionId}.jsonl`;
    const compactClient = await connectAuthed({ bin: flag('bin'), auth: flag('auth'), onMessage: makeEventLogger(out, middleware, sessionId) });
    try {
      const loaded = await loadSession(compactClient, sessionId, flag('cwd') ?? cwd);
      await applyPolicy(compactClient, sessionId, loaded, loadPolicy(), { catalogBin: flag('bin') });
      const promptInput = await middleware.beforePrompt({ sessionId, text: '/compact' }, 'manual-compact');
      const completion = waitForCompaction(compactClient, sessionId);
      const res = await compactClient.prompt(sessionId, promptInput.text);
      const result = await completion;
      middleware.emitResponse(res, sessionId, 'manual-compact');
      if (compactionFailed(result)) throw new Error('official compaction reported failure');
      console.log(`compacted ${sessionId}: status=${result.status ?? 'success'} stop=${res.stopReason} tokens=${res.usage?.totalTokens ?? '?'}`);
    } finally {
      compactClient.dispose();
    }
    return;
  }

  if (cmd === 'rescue') {
    const sessionId = args[1];
    if (!sessionId) throw new Error('usage: rescue <sessionId> [--yes]');
    const reason = flag('reason') ?? 'interrupted or stalled turn';
    const prompt = recoveryPrompt(reason);
    if (!args.includes('--yes')) {
      console.log(`dry run: would load ${sessionId} and send recovery prompt`);
      console.log(prompt);
      console.log('rerun with --yes to execute');
      return;
    }
    const out = flag('out') ?? `.devinpp/${sessionId}.jsonl`;
    const client = await connectAuthed({ bin: flag('bin'), auth: flag('auth'), onMessage: makeEventLogger(out, middleware, sessionId) });
    try {
      const loaded = await loadSession(client, sessionId, flag('cwd') ?? cwd);
      await applyPolicy(client, sessionId, loaded, loadPolicy(), { catalogBin: flag('bin') });
      const promptInput = await middleware.beforePrompt({ sessionId, text: prompt, reason }, 'rescue');
      const res = assertPromptCompleted(await client.prompt(sessionId, promptInput.text), 'rescue');
      middleware.emitResponse(res, sessionId, 'rescue');
      console.log(`rescued ${sessionId}: stop=${res.stopReason} tokens=${res.usage?.totalTokens ?? '?'}`);
    } finally {
      client.dispose();
    }
    return;
  }

  if (cmd === 'plugins') {
    const sub = args[1];
    if (!sub || sub === 'list') {
      const installed = installedPluginIds();
      console.log('curated downloadable plugins:');
      for (const plugin of pluginCatalog) console.log(`${installed.has(plugin.id) ? 'installed' : 'available'}\t${plugin.id}\t${plugin.kind}\t${plugin.summary}`);
      const official = runDevinPlugins(['list']);
      if (official.status === 0 && official.stdout.trim()) console.log(`\n${official.stdout.trim()}`);
      return;
    }
    if (sub === 'catalog') {
      for (const plugin of pluginCatalog) {
        console.log(`${plugin.id}\t${plugin.source}`);
        console.log(`  ${plugin.summary}`);
        console.log(`  risk: ${plugin.risk}`);
        console.log(`  cost: ${plugin.costNote}`);
      }
      return;
    }
    if (sub === 'install') {
      const id = args[2];
      const plugin = pluginCatalog.find((p) => p.id === id);
      if (!plugin) throw new Error(`unknown curated plugin: ${id ?? '(missing)'}; run plugins catalog`);
      const installArgs = ['install', plugin.source, '--yes'];
      if (!args.includes('--personal')) installArgs.push('--local');
      if (!args.includes('--yes')) {
        console.log(`dry run: would install ${plugin.id} from ${plugin.source} using official devin plugins installer`);
        console.log(`scope: ${args.includes('--personal') ? 'personal plugins' : 'this machine only'}`);
        console.log(`risk: ${plugin.risk}`);
        console.log('rerun with --yes to execute');
        return;
      }
      const res = runDevinPlugins(installArgs);
      process.stdout.write(res.stdout);
      process.stderr.write(res.stderr);
      if (res.status !== 0) throw new Error(`plugin install failed with exit ${res.status}`);
      return;
    }
    throw new Error('usage: plugins list|catalog|install');
  }

  if (cmd === 'watch') {
    const sessionId = args[1];
    if (!sessionId) throw new Error('usage: watch <sessionId> [--out=.devinpp/ledger.jsonl]');
    const out = flag('out') ?? '.devinpp/ledger.jsonl';
    const queuePath = flag('queue') ?? '.devinpp/queue.json';
    let lastCooldownKey: string | null = null;
    let latestUsage: ReturnType<typeof usageFrom> | null = null;
    let compactInFlight = false;
    let client: AcpClient;
    const compactPath = compactStatePath(out);
    const autoCompactFlag = !args.includes('--no-auto-compact');
    const compactThreshold = Number(flag('compact-threshold') ?? 0.7);
    if (!Number.isFinite(compactThreshold) || compactThreshold <= 0 || compactThreshold >= 1) throw new Error('--compact-threshold must be between 0 and 1');
    const maybeAutoCompact = () => {
      const contextGuardEnabled = middleware.active().some(([id]) => id === 'context-guard');
      if (!autoCompactFlag || !contextGuardEnabled || compactInFlight) return;
      const state = readCompactState(compactPath);
      const decision = shouldAutoCompact(latestUsage, state, Date.now(), compactThreshold);
      if (!decision.compact) return;
      compactInFlight = true;
      const fingerprint = decision.fingerprint ?? usageFingerprint(latestUsage);
      writeCompactState(compactPath, { lastAttemptAt: new Date().toISOString(), lastFingerprint: fingerprint, lastResult: 'attempting' });
      console.log(`context-guard: auto-compact at ${(decision.ratio * 100).toFixed(1)}% context using official /compact command`);
      void (async () => {
        try {
          await applyPolicy(client, sessionId, {}, loadPolicy(), { catalogBin: flag('bin') });
          const promptInput = await middleware.beforePrompt({ sessionId, text: '/compact' }, 'context-guard');
          const completion = waitForCompaction(client, sessionId);
          const res = await client.prompt(sessionId, promptInput.text);
          const result = await completion;
          middleware.emitResponse(res, sessionId, 'context-guard');
          if (compactionFailed(result)) throw new Error('official compaction reported failure');
          writeCompactState(compactPath, { lastAttemptAt: new Date().toISOString(), lastFingerprint: fingerprint, lastResult: 'completed' });
          console.log(`context-guard: compact completed: status=${result.status ?? 'success'} stop=${res.stopReason} tokens=${res.usage?.totalTokens ?? '?'}`);
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          writeCompactState(compactPath, { lastAttemptAt: new Date().toISOString(), lastFingerprint: fingerprint, lastResult: 'failed', lastError: message });
          console.log(`context-guard: compact failed: ${message}`);
        } finally {
          compactInFlight = false;
        }
      })();
    };
    const record = (message: any) => {
      const event = normalizeRpcLine(JSON.stringify(message));
      if (!event) return;
      appendEvent(out, event);
      middleware.emitEvent(event, sessionId, 'watch');
      if (event.type === 'usage') {
        const u = usageFrom(event);
        latestUsage = u;
        console.log(`ctx ${u.used}/${u.size} · in ${u.inputTokens} · out ${u.outputTokens}`);
      }
      if (event.type === 'agent_stopped') {
        const st = stoppedStats(event);
        console.log(`stopped: ${st.cause} · ${st.modelLabel ?? 'unknown model'} · TTFT ${st.ttftMs}ms · TPS ${st.tokensPerSec}`);
        maybeAutoCompact();
      }
      for (const alert of detectCooldown([event])) {
        console.log(`${alert.severity}	${alert.kind}	${alert.message}`);
        const cooldownKey = `${alert.at ?? ''}:${Number(alert.evidence?.resetSeconds ?? 0)}`;
        if (cooldownKey !== lastCooldownKey) {
          lastCooldownKey = cooldownKey;
          if (args.includes('--auto-rescue')) {
            const resetSeconds = Number(alert.evidence?.resetSeconds ?? 0);
            const effectiveResetSeconds = Number.isFinite(resetSeconds) && resetSeconds > 0 ? resetSeconds : 5 * 60;
            const dueAt = new Date(Date.now() + effectiveResetSeconds * 1000).toISOString();
            const item = addQueueItem(queuePath, sessionId, recoveryPrompt(alert.message), dueAt, sessionPriority(sessionId), 'watcher-cooldown');
            console.log(`auto-rescue queued durably as ${item.id}; daemon probes and dispatches after ${dueAt}${resetSeconds ? '' : ' (reset unknown; conservative fallback)'}`);
          } else if (args.includes('--auto-queue')) {
            const item = addQueueItem(queuePath, sessionId, recoveryPrompt(alert.message));
            console.log(`queued recovery ${item.id} in ${queuePath}; dispatch manually after the reset`);
          } else {
            console.log(`rescue suggested: devinpp rescue ${sessionId} --yes`);
          }
        }
      }
    };
    client = await connectAuthed({
      bin: flag('bin'),
      auth: flag('auth'),
      onMessage: record,
    });
    await loadSession(client, sessionId, flag('cwd') ?? cwd);
    console.log(`watching ${sessionId}; logging to ${out}; Ctrl+C to stop`);
    return;
  }

  if (cmd === 'smoke') {
    if (!args.includes('--yes')) {
      console.log('dry run: would create one local ask-mode session, force model=swe-2-high speed=standard, send one minimal prompt, log events, then close/delete it');
      console.log('rerun with --yes to execute; this uses the free SWE-2 model but still counts against free-model rate limits');
      return;
    }
    const client = await connectAuthed({ bin: flag('bin'), auth: flag('auth') });
    let sessionId = '';
    try {
      const sessionCwd = flag('cwd') ?? cwd;
      const session = await client.sessionNew(sessionCwd, []);
      sessionId = session.sessionId as string;
      const model = await applyPolicy(client, sessionId, session, loadPolicy(), { catalogBin: flag('bin') });
      await client.setConfigOption(sessionId, 'mode', 'ask');
      const out = flag('out') ?? `.devinpp/${sessionId}.jsonl`;
      const logEvent = makeEventLogger(out, middleware, sessionId);
      client.tap((method, params) => logEvent({ jsonrpc: '2.0', method, params }));
      const res = assertPromptCompleted(await client.prompt(sessionId, 'Reply with exactly: OK'), 'smoke');
      console.log(`smoke session: ${sessionId} · model=${model.model} · speed=${model.speed} · stop=${res.stopReason} · tokens=${res.usage?.totalTokens ?? '?'} · output=${res.usage?.outputTokens ?? '?'}`);
      summarize(readEvents(out));
      console.log(`ledger: ${out}`);
    } finally {
      if (sessionId) await client.closeSession(sessionId);
      client.dispose();
    }
    return;
  }


  if (cmd === 'new') {
    const targetCwd = flag('cwd') ?? cwd;
    const requestedModel = flag('model');
    const prompt = flag('prompt');
    if (prompt && !args.includes('--yes')) {
      console.log('dry run: would create a local Devin session');
      console.log(`cwd: ${targetCwd}`);
      console.log(`model: ${requestedModel ?? '(session default)'}`);
      console.log(`prompt: ${prompt.slice(0, 500)}${prompt.length > 500 ? '…' : ''}`);
      console.log('rerun with --yes to create the session and send the prompt');
      return;
    }
    const policy = loadPolicy();
    let canonicalModel: string | null = null;
    if (requestedModel) {
      const catalog = readModelCatalog({ bin: flag('bin') });
      const entry = findModelCatalogEntry(catalog.entries, requestedModel);
      if (!entry) throw new Error(`model is not in the official catalog: ${requestedModel}`);
      canonicalModel = entry.uid;
      const allowedUids = policy.allowedModels.map((model) => findModelCatalogEntry(catalog.entries, model)?.uid ?? model);
      if (policy.masterSwitch && policy.mode === 'enforce' && (!allowedUids.includes(entry.uid) || entry.free !== true)) {
        throw new Error(`cost-guard enforce rejected paid or non-allowlisted model: ${entry.uid}`);
      }
    }
    const client = await connectAuthed({ bin: flag('bin'), auth: flag('auth') });
    let sessionId: string | null = null;
    try {
      let session = await client.sessionNew(targetCwd, []);
      sessionId = session.sessionId as string;
      if (canonicalModel) {
        const updated = await client.setConfigOption(sessionId, 'model', canonicalModel);
        session = { ...session, configOptions: updated?.configOptions ?? session.configOptions };
      }
      const model = await applyPolicy(client, sessionId, session, policy, { catalogBin: flag('bin') });
      if (!prompt) {
        console.log(`${sessionId}	model=${model.model ?? 'unverified'}	speed=${model.speed ?? 'unverified'}`);
        console.log('created local session without prompting; use devinpp watch/rescue/queue or open it in Desktop');
      } else {
        const result = assertPromptCompleted(await client.prompt(sessionId, prompt), 'new session prompt');
        console.log(`${sessionId}	model=${model.model ?? canonicalModel ?? 'unverified'}	stop=${result.stopReason}	outputTokens=${result.usage?.outputTokens ?? 0}`);
      }
    } finally {
      await releaseSessionOwnership(client, sessionId);
    }
    return;
  }

  if (cmd === 'list') {
    const client = await connectAuthed({ bin: flag('bin'), auth: flag('auth') });
    try {
      const res = await withTimeout(client.sessionList(flag('cwd')), 10_000, 'session/list timed out');
      for (const s of (res.sessions ?? []) as any[]) console.log(`${s.sessionId}\t${s.title ?? '(untitled)'}\t${s.cwd ?? ''}\t${s.updatedAt ?? ''}`);
    } finally {
      client.dispose();
    }
    return;
  }

  if (cmd === 'log') {
    const sessionId = args[1];
    if (!sessionId) throw new Error('usage: log <sessionId> [--out=.devinpp/ledger.jsonl]');
    const out = flag('out') ?? '.devinpp/ledger.jsonl';
    const logEvent = makeEventLogger(out, middleware, sessionId);
    const client = await connectAuthed({
      bin: flag('bin'),
      auth: flag('auth'),
      onEvent: verbose ? (method) => console.error(`[event] ${method}`) : undefined,
      onMessage: logEvent,
    });
    try {
      await loadSession(client, sessionId, flag('cwd') ?? cwd);
    } catch (e) {
      client.dispose();
      throw e;
    }
    console.log(`logging ${sessionId} ACP events to ${out}; Ctrl+C to stop`);
    return;
  }

  throw new Error(`unknown command: ${cmd}`);
}

main().catch((e) => {
  console.error('error:', e.message);
  process.exit(1);
});
