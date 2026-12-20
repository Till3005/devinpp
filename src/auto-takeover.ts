export const TAKEOVER_GRACE_MS = 10_000;
export const WAKE_GRACE_MS = 30_000;
export const CONSECUTIVE_FAILS_BEFORE_TAKEOVER = 3;
export const MAX_RESTARTS_PER_HOUR = 6;
export const MAX_BACKOFF_MS = 30 * 60_000;

// codex++ wake-from-sleep fix: after macOS sleep the CDP port stays unreachable
// for many seconds, so miss-counting right after wake falsely fires restarts.
// Wake detection must compare wall vs monotonic clocks: the monotonic clock does
// not tick during sleep, so a mono-gap alone never fires. Two signatures count
// as a wake/stall: wall advanced far past monotonic (sleep), or the wall clock
// itself jumped far beyond the expected tick (stall, or platforms where
// monotonic does tick through sleep).
export const WAKE_SKEW_MIN_MS = 15_000;
export const WAKE_GAP_MIN_MS = 60_000;

export function createWakeDetector(opts: { minSkewMs?: number; minGapMs?: number } = {}) {
  const minSkewMs = opts.minSkewMs ?? WAKE_SKEW_MIN_MS;
  const minGapMs = opts.minGapMs ?? WAKE_GAP_MIN_MS;
  let last: { wall: number; mono: number } | null = null;
  return (wallMs: number, monoMs: number): number => {
    const prev = last;
    last = { wall: wallMs, mono: monoMs };
    if (!prev) return 0;
    const wallDelta = wallMs - prev.wall;
    const skewMs = wallDelta - (monoMs - prev.mono);
    if (skewMs > minSkewMs || wallDelta > minGapMs) return Math.max(0, wallDelta);
    return 0;
  };
}

export type AutoTakeoverStatus = 'off' | 'watching' | 'ready' | 'taking_over' | 'paused_active_turn' | 'paused_instance' | 'backoff' | 'degraded';

export interface AutoTakeoverState {
  enabled: boolean;
  status: AutoTakeoverStatus;
  detail: string;
  consecutiveUnattached: number;
  restartsInLastHour: number;
  nextRetryAt: string | null;
  pausedInstanceKey: string | null;
  lastActionAt: string | null;
  lastError: string | null;
  wakeGraceUntil: string | null;
}

export class AutoTakeoverController {
  #enabled: boolean;
  #now: () => number;
  #onTakeover: (input: { pid: number; lstart: string }) => Promise<{ ok: boolean; error?: string }>;
  #consecutiveUnattached = 0;
  #restartTimestamps: number[] = [];
  #nextRetryAtMs = 0;
  #pausedInstanceKey: string | null = null;
  #wakeGraceUntilMs = 0;
  #lastActionAtMs = 0;
  #lastManagedLaunchAtMs = 0;
  #lastError: string | null = null;
  #status: AutoTakeoverStatus = 'off';
  #detail = '自动接管未启用';
  #inFlight: Promise<unknown> | null = null;

  constructor(opts: { enabled?: boolean; now?: () => number; onTakeover: (input: { pid: number; lstart: string }) => Promise<{ ok: boolean; error?: string }> }) {
    this.#enabled = opts.enabled ?? false;
    this.#now = opts.now ?? Date.now;
    this.#onTakeover = opts.onTakeover;
    this.#status = this.#enabled ? 'watching' : 'off';
  }

  setEnabled(enabled: boolean) {
    this.#enabled = enabled;
    if (!enabled) {
      this.#consecutiveUnattached = 0;
      this.#pausedInstanceKey = null;
      this.#status = 'off';
      this.#detail = '自动接管未启用';
    } else {
      this.#status = 'watching';
      this.#detail = '自动接管已启用，正在观察';
    }
  }

  markManagedLaunch() {
    this.#lastManagedLaunchAtMs = this.#now();
  }

  getState(): AutoTakeoverState {
    const now = this.#now();
    return {
      enabled: this.#enabled,
      status: this.#status,
      detail: this.#detail,
      consecutiveUnattached: this.#consecutiveUnattached,
      restartsInLastHour: this.#restartTimestamps.filter((at) => now - at < 60 * 60_000).length,
      nextRetryAt: this.#nextRetryAtMs > now ? new Date(this.#nextRetryAtMs).toISOString() : null,
      pausedInstanceKey: this.#pausedInstanceKey,
      lastActionAt: this.#lastActionAtMs ? new Date(this.#lastActionAtMs).toISOString() : null,
      lastError: this.#lastError,
      wakeGraceUntil: this.#wakeGraceUntilMs > now ? new Date(this.#wakeGraceUntilMs).toISOString() : null,
    };
  }

  #set(status: AutoTakeoverStatus, detail: string): AutoTakeoverState {
    this.#status = status;
    this.#detail = detail;
    return this.getState();
  }

  async observe(input: { appRunning: boolean; pid: number | null; lstart: string | null; cdpReachable: boolean; injectorState: 'live' | 'attached' | 'detached' | 'stale'; activeTurnsCount: number; wakeGapMs?: number }): Promise<AutoTakeoverState> {
    const now = this.#now();
    if (!this.#enabled) {
      this.#consecutiveUnattached = 0;
      return this.#set('off', '自动接管未启用');
    }
    if (typeof input.wakeGapMs === 'number' && input.wakeGapMs > 0) {
      this.#wakeGraceUntilMs = now + WAKE_GRACE_MS;
      this.#consecutiveUnattached = 0;
    }
    if (now < this.#wakeGraceUntilMs) {
      this.#consecutiveUnattached = 0;
      return this.#set('watching', '检测到系统休眠或长时间挂起，唤醒宽限期内暂不接管');
    }
    if (now - this.#lastManagedLaunchAtMs < TAKEOVER_GRACE_MS) {
      return this.#set('watching', '托管启动宽限期内，暂不接管');
    }
    if (!input.appRunning) {
      this.#consecutiveUnattached = 0;
      this.#pausedInstanceKey = null;
      return this.#set('watching', 'Devin Desktop 未运行，等待用户启动');
    }
    if (input.cdpReachable) {
      this.#consecutiveUnattached = 0;
      this.#pausedInstanceKey = null;
      if (input.injectorState === 'live' || input.injectorState === 'attached') {
        return this.#set('ready', 'Devin Desktop 已挂载，HUD 注入正常');
      }
      return this.#set('degraded', `CDP 可达但 HUD 注入异常（${input.injectorState}），不自动重启`);
    }
    const instanceKey = `${input.pid ?? 0}:${input.lstart ?? ''}`;
    if (this.#pausedInstanceKey === instanceKey) {
      return this.#set('paused_instance', '该实例接管失败过，已暂停自动接管直至实例变化');
    }
    if (input.activeTurnsCount > 0) {
      return this.#set('paused_active_turn', `检测到 ${input.activeTurnsCount} 个活跃回合，暂停自动接管`);
    }
    this.#consecutiveUnattached += 1;
    if (this.#consecutiveUnattached < CONSECUTIVE_FAILS_BEFORE_TAKEOVER) {
      return this.#set('watching', `Devin Desktop 未挂载（${this.#consecutiveUnattached}/${CONSECUTIVE_FAILS_BEFORE_TAKEOVER} 次确认）`);
    }
    this.#restartTimestamps = this.#restartTimestamps.filter((at) => now - at < 60 * 60_000);
    if (this.#restartTimestamps.length >= MAX_RESTARTS_PER_HOUR) {
      return this.#set('backoff', '本小时重启次数已达上限，暂停自动接管');
    }
    if (now < this.#nextRetryAtMs) {
      return this.#set('backoff', `退避中，${new Date(this.#nextRetryAtMs).toISOString()} 后重试`);
    }
    if (this.#inFlight) {
      return this.#set('taking_over', '接管进行中');
    }
    if (input.pid == null) {
      return this.#set('watching', '未找到 Devin Desktop 主进程');
    }
    const pid = input.pid;
    const lstart = input.lstart ?? '';
    const failures = this.#restartTimestamps.length;
    const takeover = (async () => {
      try {
        const result = await this.#onTakeover({ pid, lstart });
        this.#lastActionAtMs = this.#now();
        if (result.ok) {
          this.#restartTimestamps.push(this.#now());
          this.#consecutiveUnattached = 0;
          this.#lastError = null;
          this.markManagedLaunch();
          this.#set('taking_over', '已触发平滑重启并挂载，等待 CDP 上线');
        } else {
          this.#pausedInstanceKey = instanceKey;
          this.#lastError = result.error ?? 'takeover failed';
          this.#nextRetryAtMs = this.#now() + Math.min(MAX_BACKOFF_MS, 30_000 * 2 ** Math.max(0, failures));
          this.#set('paused_instance', `接管失败：${this.#lastError}`);
        }
      } catch (error) {
        this.#pausedInstanceKey = instanceKey;
        this.#lastError = error instanceof Error ? error.message : String(error);
        this.#nextRetryAtMs = this.#now() + Math.min(MAX_BACKOFF_MS, 30_000 * 2 ** Math.max(0, failures));
        this.#set('paused_instance', `接管异常：${this.#lastError}`);
      }
    })();
    this.#inFlight = takeover.finally(() => {
      this.#inFlight = null;
    });
    return this.#set('taking_over', '正在平滑重启 Devin Desktop 并挂载调试端口');
  }
}
