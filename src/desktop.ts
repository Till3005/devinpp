import { execFile, spawnSync } from 'node:child_process';
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { getProcessSnapshot } from './process-table.ts';
import { findDevinDesktopMainProcess } from './runtime-health.ts';
import { devinppDataDir } from './state-paths.ts';

export type MacosLaunchAction = 'launch_new' | 'reuse_running' | 'restart_and_mount';

export function selectMacosLaunchAction(appRunning: boolean, cdpReachable: boolean): MacosLaunchAction {
  if (!appRunning) return 'launch_new';
  if (cdpReachable) return 'reuse_running';
  return 'restart_and_mount';
}

export interface DesktopLaunchResult {
  ok: boolean;
  action: MacosLaunchAction;
  needsConfirm?: boolean;
  reason?: 'unattached_running' | 'active_turns' | 'not_installed' | 'quit_timeout' | 'cdp_timeout' | 'error';
  pid?: number | null;
  port: number;
  cdpReachable: boolean;
  activeTurnsCount?: number;
  message: string;
}

export interface DesktopInstance {
  pid: number;
  port: number;
  startedAt: string;
}

const DEVIN_BINARY = '/Applications/Devin.app/Contents/MacOS/Devin';
const DEFAULT_APP_PATH = '/Applications/Devin.app';

function desktopStateFile() {
  return join(devinppDataDir(), 'desktop.json');
}

export function readInstance(): DesktopInstance | null {
  const stateFile = join(devinppDataDir(), 'desktop.json');
  if (!existsSync(stateFile)) return null;
  try {
    const inst = JSON.parse(readFileSync(stateFile, 'utf8')) as DesktopInstance;
    const alive = spawnSync('kill', ['-0', String(inst.pid)], { stdio: 'ignore' }).status === 0;
    return alive ? inst : null;
  } catch {
    return null;
  }
}

export function isCdpUp(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) })
      .then((r) => resolve(r.ok))
      .catch(() => resolve(false));
  });
}

function execFileAsync(file: string, args: string[]): Promise<{ status: number; stdout: string; stderr: string; error: string | null }> {
  return new Promise((resolve) => {
    execFile(file, args, { encoding: 'utf8', timeout: 15_000 }, (error, stdout, stderr) => {
      resolve({
        status: error ? (typeof (error as { code?: number }).code === 'number' ? (error as { code?: number }).code! : 1) : 0,
        stdout: typeof stdout === 'string' ? stdout : '',
        stderr: typeof stderr === 'string' ? stderr : '',
        error: error ? String(error) : null,
      });
    });
  });
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function activateDesktop(appPath = DEFAULT_APP_PATH): Promise<boolean> {
  return execFileAsync('open', ['-a', appPath]).then((result) => result.status === 0);
}

function writeDesktopState(inst: DesktopInstance) {
  mkdirSync(devinppDataDir(), { recursive: true });
  writeFileSync(desktopStateFile(), JSON.stringify(inst, null, 2));
}

async function waitForCdp(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isCdpUp(port)) return true;
    await sleep(500);
  }
  return false;
}

async function launchNewInstance(appPath: string, port: number): Promise<{ launched: boolean; error: string | null }> {
  const result = await execFileAsync('open', ['-a', appPath, '--args', `--remote-debugging-port=${port}`]);
  return { launched: result.status === 0, error: result.error ?? (result.status !== 0 ? result.stderr || `open exited ${result.status}` : null) };
}

export async function launchOrMountDesktop(opts: { port?: number; restartIfUnattached?: boolean; force?: boolean; activeTurnsCount?: number; appPath?: string; onCdpReady?: () => Promise<void> | void } = {}): Promise<DesktopLaunchResult> {
  const port = opts.port ?? 9222;
  const appPath = opts.appPath ?? DEFAULT_APP_PATH;
  if (!existsSync(appPath)) {
    return { ok: false, action: 'launch_new', reason: 'not_installed', port, cdpReachable: false, message: `Devin Desktop 未安装（${appPath} 不存在）` };
  }
  const snapshot = await getProcessSnapshot({ force: true });
  const mainProc = findDevinDesktopMainProcess(snapshot.entries);
  const appRunning = mainProc !== null;
  const cdpReachable = await isCdpUp(port);
  const action = selectMacosLaunchAction(appRunning, cdpReachable);

  if (action === 'reuse_running') {
    await activateDesktop(appPath);
    await opts.onCdpReady?.();
    return { ok: true, action, pid: mainProc?.pid ?? null, port, cdpReachable: true, message: 'Devin Desktop 已开启调试端口，已切换至窗口并同步 HUD。' };
  }

  if (action === 'launch_new') {
    const launch = await launchNewInstance(appPath, port);
    if (!launch.launched) {
      return { ok: false, action, reason: 'error', pid: null, port, cdpReachable: false, message: `Devin Desktop 启动失败：${launch.error ?? 'unknown'}` };
    }
    const up = await waitForCdp(port, 25_000);
    if (!up) {
      return { ok: false, action, reason: 'cdp_timeout', pid: null, port, cdpReachable: false, message: 'Devin Desktop 已启动，但 25 秒内调试端口未就绪' };
    }
    const after = await getProcessSnapshot({ force: true });
    const launched = findDevinDesktopMainProcess(after.entries);
    writeDesktopState({ pid: launched?.pid ?? 0, port, startedAt: new Date().toISOString() });
    await opts.onCdpReady?.();
    return { ok: true, action, pid: launched?.pid ?? null, port, cdpReachable: true, message: 'Devin Desktop 已带调试端口启动并挂载 HUD。' };
  }

  if (!opts.restartIfUnattached) {
    return {
      ok: false,
      action,
      needsConfirm: true,
      reason: 'unattached_running',
      pid: mainProc?.pid ?? null,
      port,
      cdpReachable: false,
      activeTurnsCount: opts.activeTurnsCount ?? 0,
      message: 'Devin Desktop 正在运行但未开启调试端口，需要平滑退出并带调试参数重启后才能挂载增强。',
    };
  }
  if ((opts.activeTurnsCount ?? 0) > 0 && !opts.force) {
    return {
      ok: false,
      action,
      needsConfirm: true,
      reason: 'active_turns',
      pid: mainProc?.pid ?? null,
      port,
      cdpReachable: false,
      activeTurnsCount: opts.activeTurnsCount ?? 0,
      message: '检测到有正在运行的 Devin 回合，强制重启可能中断当前输出。',
    };
  }

  const quit = await execFileAsync('osascript', ['-e', 'tell application "Devin" to quit']);
  if (quit.error && quit.status !== 0) {
    const check = await getProcessSnapshot({ force: true });
    if (findDevinDesktopMainProcess(check.entries)) {
      return { ok: false, action, reason: 'error', pid: mainProc?.pid ?? null, port, cdpReachable: false, message: `平滑退出请求失败：${quit.stderr || quit.error}` };
    }
  }
  const oldPid = mainProc?.pid ?? null;
  const quitDeadline = Date.now() + 10_000;
  let exited = false;
  while (Date.now() < quitDeadline) {
    await sleep(300);
    const check = await getProcessSnapshot({ force: true });
    const still = findDevinDesktopMainProcess(check.entries);
    if (!still || (oldPid != null && still.pid !== oldPid)) {
      exited = true;
      break;
    }
  }
  if (!exited) {
    return { ok: false, action, reason: 'quit_timeout', pid: mainProc?.pid ?? null, port, cdpReachable: false, activeTurnsCount: opts.activeTurnsCount ?? 0, message: 'Devin Desktop 在 10 秒内未能平滑退出，未执行强制终止' };
  }
  const launch = await launchNewInstance(appPath, port);
  if (!launch.launched) {
    return { ok: false, action, reason: 'error', pid: null, port, cdpReachable: false, message: `重启启动失败：${launch.error ?? 'unknown'}` };
  }
  const up = await waitForCdp(port, 25_000);
  if (!up) {
    return { ok: false, action, reason: 'cdp_timeout', pid: null, port, cdpReachable: false, message: 'Devin Desktop 已重启，但 25 秒内调试端口未就绪' };
  }
  const after = await getProcessSnapshot({ force: true });
  const launched = findDevinDesktopMainProcess(after.entries);
  writeDesktopState({ pid: launched?.pid ?? 0, port, startedAt: new Date().toISOString() });
  await opts.onCdpReady?.();
  return { ok: true, action, pid: launched?.pid ?? null, port, cdpReachable: true, message: 'Devin Desktop 已平滑重启并挂载 HUD。' };
}

export async function launchDesktop(port = 9222): Promise<DesktopInstance> {
  const existing = readInstance();
  if (existing && await isCdpUp(existing.port)) return existing;
  if (!existsSync(DEVIN_BINARY)) throw new Error(`Devin Desktop not found at ${DEVIN_BINARY}`);
  const result = await launchOrMountDesktop({ port, restartIfUnattached: true, force: false });
  if (!result.ok) throw new Error(result.message);
  const inst: DesktopInstance = { pid: result.pid ?? 0, port, startedAt: new Date().toISOString() };
  return inst;
}
