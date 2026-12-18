import type { ProcessEntry } from './process-table.ts';

export interface RuntimeHealthReport {
  checkedAt: string;
  overall: 'ready' | 'needs_mount' | 'desktop_stopped' | 'degraded';
  summary: string;
  nextAction: { kind: 'none' | 'launch_desktop' | 'restart_mount_desktop' | 'inspect_doctor' | 'install_service'; label: string; detail: string };
  daemon: { status: 'running' | 'degraded'; pid: number; port: number; address: string; uptimeSec: number; eventLoopLagMs: number; maxEventLoopLagMs: number; launchdInstalled: boolean; launchdRunning: boolean };
  devinApp: { installed: boolean; appPath: string; status: 'running_attached' | 'running_unattached' | 'stopped' | 'not_installed'; pid: number | null; lstart: string | null; cdpPort: number; cdpReachable: boolean; unattached: boolean; activeTurnsCount: number; message: string };
  debugger: { status: 'live' | 'attached' | 'detached' | 'stale'; port: number; address: string; lastError: string | null; message: string };
}

const DEVIN_MAIN_BINARY = '/Applications/Devin.app/Contents/MacOS/Devin';

export function findDevinDesktopMainProcess(entries: ProcessEntry[]): ProcessEntry | null {
  const matches = entries.filter((entry) => {
    const command = entry.command.trim();
    if (command.includes('--type=')) return false;
    if (command.includes('Devin Helper')) return false;
    if (command.includes('devin acp')) return false;
    return command === DEVIN_MAIN_BINARY || command.startsWith(`${DEVIN_MAIN_BINARY} `);
  });
  if (!matches.length) return null;
  return matches.sort((a, b) => (a.ppid === 1 ? 0 : 1) - (b.ppid === 1 ? 0 : 1) || a.pid - b.pid)[0];
}

export function assessRuntimeHealth(input: {
  entries: ProcessEntry[];
  cdpPort: number;
  cdpReachable: boolean;
  injectorState: 'live' | 'attached' | 'detached' | 'stale';
  injectorError: string | null;
  activeTurnsCount: number;
  daemon: RuntimeHealthReport['daemon'];
  appInstalled?: boolean;
  appPath?: string;
}): RuntimeHealthReport {
  const appPath = input.appPath ?? '/Applications/Devin.app';
  const installed = input.appInstalled ?? true;
  const mainProcess = findDevinDesktopMainProcess(input.entries);
  const running = mainProcess !== null;
  const unattached = running && !input.cdpReachable;
  const devinStatus: RuntimeHealthReport['devinApp']['status'] = !installed
    ? 'not_installed'
    : !running
      ? 'stopped'
      : input.cdpReachable
        ? 'running_attached'
        : 'running_unattached';
  const debuggerStatus = input.injectorState;
  const overall: RuntimeHealthReport['overall'] =
    input.daemon.status === 'running' && devinStatus === 'running_attached' && (debuggerStatus === 'live' || debuggerStatus === 'attached')
      ? 'ready'
      : devinStatus === 'running_unattached'
        ? 'needs_mount'
        : devinStatus === 'stopped' || devinStatus === 'not_installed'
          ? 'desktop_stopped'
          : 'degraded';

  let summary: string;
  let nextAction: RuntimeHealthReport['nextAction'];
  if (overall === 'ready') {
    summary = '运行就绪：Daemon、Devin Desktop 与 HUD 注入全部正常';
    nextAction = { kind: 'none', label: '无需操作', detail: '三层运行时全部健康' };
  } else if (overall === 'needs_mount') {
    summary = 'Devin Desktop 正在运行但未开启调试端口，需要重启并挂载';
    nextAction = { kind: 'restart_mount_desktop', label: '重启并挂载 Devin Desktop', detail: '平滑退出后以 --remote-debugging-port 重启，HUD 才能注入' };
  } else if (overall === 'desktop_stopped') {
    summary = installed ? 'Devin Desktop 未运行' : 'Devin Desktop 未安装';
    nextAction = installed
      ? { kind: 'launch_desktop', label: '启动 Devin Desktop', detail: '以调试端口启动并自动挂载 HUD' }
      : { kind: 'inspect_doctor', label: '检查安装', detail: 'Devin Desktop 未安装，请先安装 Devin' };
  } else if (input.daemon.status !== 'running') {
    summary = 'Daemon 运行但处于降级状态（事件循环滞后或 launchd 异常）';
    nextAction = { kind: 'install_service', label: '修复 Daemon 服务', detail: 'launchd 服务未安装或未运行' };
  } else {
    summary = '运行降级：CDP 可达但 HUD 注入异常';
    nextAction = { kind: 'inspect_doctor', label: '运行体检', detail: input.injectorError ?? 'HUD 注入器 detached/stale' };
  }

  const devinMessage = devinStatus === 'running_attached'
    ? `Devin Desktop 已挂载调试端口 (pid ${mainProcess?.pid})`
    : devinStatus === 'running_unattached'
      ? `Devin Desktop 运行中但未开启调试端口 (pid ${mainProcess?.pid})`
      : devinStatus === 'stopped'
        ? 'Devin Desktop 未运行'
        : 'Devin Desktop 未安装';
  const debuggerMessage = debuggerStatus === 'live'
    ? 'HUD 实时注入中'
    : debuggerStatus === 'attached'
      ? 'HUD 已连接'
      : debuggerStatus === 'stale'
        ? 'HUD 注入停滞'
        : 'HUD 未连接';

  return {
    checkedAt: new Date().toISOString(),
    overall,
    summary,
    nextAction,
    daemon: input.daemon,
    devinApp: {
      installed,
      appPath,
      status: devinStatus,
      pid: mainProcess?.pid ?? null,
      lstart: mainProcess?.lstart ?? null,
      cdpPort: input.cdpPort,
      cdpReachable: input.cdpReachable,
      unattached,
      activeTurnsCount: input.activeTurnsCount,
      message: devinMessage,
    },
    debugger: {
      status: debuggerStatus,
      port: input.cdpPort,
      address: `http://127.0.0.1:${input.cdpPort}`,
      lastError: input.injectorError,
      message: debuggerMessage,
    },
  };
}
