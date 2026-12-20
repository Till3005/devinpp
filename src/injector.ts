import { createHash } from 'node:crypto';

// CDP injector: pushes daemon state into the real Devin Desktop workbench.
// Design: the payload is idempotent, so the poll loop re-evaluating it IS the
// re-injection mechanism — no lifecycle event subscription needed.

export type InjectorState = 'detached' | 'attached' | 'live' | 'stale';

export const RATE_LIMIT_NOTIFICATION_PARSER = String.raw`
function parseRateLimitNotificationText(text, nowMs) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (!/(rate\s*limit|cooldown|429|限流|速率限制|频率限制)/i.test(normalized)) return null;
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const utcExact = normalized.match(/\b(?:at|until)\s+(\d{1,2}):(\d{2})(?:\s*(am|pm))?\s*UTC\b/i);
  if (utcExact) {
    let hour = Number(utcExact[1]);
    const minute = Number(utcExact[2]);
    const meridiem = String(utcExact[3] || '').toLowerCase();
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
    if (hour >= 0 && hour < 24 && minute >= 0 && minute < 60) {
      const current = new Date(now);
      let resetMs = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), current.getUTCDate(), hour, minute, 0, 0);
      if (resetMs < now - 5 * 60000) resetMs += 24 * 3600000;
      return { resetAt: new Date(resetMs).toISOString(), text: normalized.slice(0, 500) };
    }
  }
  const resetSeconds = normalized.match(/reset_seconds\\?["']?\s*:\s*"?(\d+)/i);
  if (resetSeconds) {
    const seconds = Number(resetSeconds[1]);
    if (Number.isFinite(seconds) && seconds > 0 && seconds <= 24 * 3600) return { resetAt: new Date(now + seconds * 1000).toISOString(), text: normalized.slice(0, 500) };
  }
  let m = normalized.match(/(?:in|after|within)\s+(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?)\b/i);
  if (!m) m = normalized.match(/(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?)\s+(?:until|before)\s+(?:reset|retry|recovery|availability)/i);
  if (!m) m = normalized.match(/(\d+)\s*(秒|分钟|小时)\s*后(?:重置|恢复|重试|可用|续跑)?/);
  if (!m) m = normalized.match(/(?:还有|剩余)\s*(\d+)\s*(秒|分钟|小时)/);
  if (m) {
    const amount = Number(m[1]);
    const unit = String(m[2] || '').toLowerCase();
    if (Number.isFinite(amount) && amount > 0) {
      const ms = /hour|小时/.test(unit) ? amount * 3600000 : /minute|min|分钟/.test(unit) ? amount * 60000 : amount * 1000;
      if (ms > 0 && ms <= 24 * 3600000) return { resetAt: new Date(now + ms).toISOString(), text: normalized.slice(0, 500) };
    }
  }
  m = normalized.match(/(?:reset at|resets at|retry at|available at|until)\s+(\d{1,2}):(\d{2})\s*(am|pm)?/i);
  if (!m) m = normalized.match(/(?:重置时间|恢复时间|重试时间|直到|截至)\D{0,10}(\d{1,2})[:：](\d{2})/);
  if (m) {
    let hour = Number(m[1]);
    const minute = Number(m[2]);
    const meridiem = String(m[3] || '').toLowerCase();
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
    if (hour >= 0 && hour < 24 && minute >= 0 && minute < 60) {
      const d = new Date(now);
      d.setHours(hour, minute, 0, 0);
      if (d.getTime() <= now) d.setDate(d.getDate() + 1);
      return { resetAt: d.toISOString(), text: normalized.slice(0, 500) };
    }
  }
  return { resetAt: null, text: normalized.slice(0, 500) };
}
`;

const HUD_PAYLOAD_RAW = `
// section 1: bootstrap wrapper, theme, css, dom helpers
(function devinppBootstrap(state) {
  var VERSION = '__DPP_VERSION__';
  function installRuntime() {
  // ---- generation token ------------------------------------------------------
  // every installRuntime call is one generation: a reinjection brings a whole new
  // set of closures, but the old generation's timers and listeners stay attached
  // to the page and only trust flags inside their own closure. each persistent
  // hook captures this number and self-terminates once a newer generation is
  // live, so reinjection replaces the machinery instead of stacking it.
  const generation = window.__devinppGeneration = (window.__devinppGeneration || 0) + 1;
  const staleGeneration = () => generation !== window.__devinppGeneration;
  // ---- adaptive theme engine: devin desktop native css vars with fallbacks --
  function dppTheme() {
    let light = false;
    try {
      const bg = getComputedStyle(document.body).backgroundColor || '';
      const m = bg.match(/rgba?\\((\\s*[\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)/);
      if (m) {
        const lum = (0.2126 * (+m[1]) + 0.7152 * (+m[2]) + 0.0722 * (+m[3])) / 255;
        light = lum > 0.5;
      }
    } catch (e) {}
    const dark = {
      light: false,
      bg: 'rgba(24,24,26,0.72)', surface: 'rgba(30,30,32,0.92)', border: 'rgba(255,255,255,0.09)',
      fg: 'rgba(255,255,255,0.88)', dim: 'rgba(255,255,255,0.52)', faint: 'rgba(255,255,255,0.34)',
      primary: 'rgba(240,240,240,0.96)', primaryFg: 'rgba(18,18,20,0.96)',
      shadow: '0 1px 2px rgba(0,0,0,0.3),0 10px 36px rgba(0,0,0,0.42)', scrim: 'rgba(0,0,0,0.32)',
      hover: 'rgba(255,255,255,0.06)', inputBg: 'rgba(255,255,255,0.055)', inputBorder: 'rgba(255,255,255,0.1)',
    };
    const lite = {
      light: true,
      bg: 'rgba(250,250,250,0.78)', surface: 'rgba(255,255,255,0.94)', border: 'rgba(0,0,0,0.1)',
      fg: 'rgba(24,24,26,0.88)', dim: 'rgba(24,24,26,0.55)', faint: 'rgba(24,24,26,0.38)',
      primary: 'rgba(24,24,26,0.92)', primaryFg: 'rgba(255,255,255,0.97)',
      shadow: '0 1px 2px rgba(0,0,0,0.06),0 10px 34px rgba(0,0,0,0.16)', scrim: 'rgba(30,30,30,0.16)',
      hover: 'rgba(0,0,0,0.055)', inputBg: 'rgba(0,0,0,0.04)', inputBorder: 'rgba(0,0,0,0.12)',
    };
    return light ? lite : dark;
  }
  function installHudStyle() {
    let el = document.getElementById('devinpp-hud-style');
    if (!el) {
      el = document.createElement('style');
      el.id = 'devinpp-hud-style';
      (document.head || document.documentElement).appendChild(el);
    }
    const t = dppTheme();
    document.documentElement.setAttribute('data-dpp-theme', t.light ? 'light' : 'dark');
    // liquid glass for the floating surfaces (dock + ⌘K palette): clear glass
    // blur(16px) saturate(170%) over a tuned tint, top-lit edge highlight, matte
    // inset well for reading areas. engines without backdrop-filter (or users
    // with reduced transparency) keep the legacy opaque fills.
    let glassOk = false;
    try {
      glassOk = !!(window.CSS && CSS.supports && CSS.supports('backdrop-filter', 'blur(1px)'))
        && !(window.matchMedia && window.matchMedia('(prefers-reduced-transparency: reduce)').matches);
    } catch (e) {}
    const glassVars = glassOk
      ? (t.light
        ? ':root{--dpp-glass-bg:rgba(252,252,253,0.62);--dpp-glass-blur:blur(16px) saturate(170%);--dpp-glass-edge:inset 0 1px 0 rgba(255,255,255,0.6);--dpp-glass-text-shadow:0 0.5px 2px rgba(255,255,255,0.45);--dpp-inset-card:rgba(0,0,0,0.05)}'
        : ':root{--dpp-glass-bg:rgba(20,20,22,0.55);--dpp-glass-blur:blur(16px) saturate(170%);--dpp-glass-edge:inset 0 1px 0 rgba(255,255,255,0.12);--dpp-glass-text-shadow:0 0.5px 2px rgba(0,0,0,0.32);--dpp-inset-card:rgba(0,0,0,0.22)}')
      : ':root{--dpp-glass-bg:var(--dpp-surface);--dpp-glass-blur:none;--dpp-glass-edge:inset 0 0 0 transparent;--dpp-glass-text-shadow:none;--dpp-inset-card:transparent}';
    const darkFallbacks = ':root[data-dpp-theme="dark"]{--dpp-fbg-ch:31 31 31;--dpp-fbg2-ch:38 38 38;--dpp-finput-ch:20 20 20;--dpp-fborder-ch:255 255 255 / .08;--dpp-fborder2-ch:255 255 255 / .14;--dpp-ffg-ch:255 255 255 / .9;--dpp-ffg2-ch:255 255 255 / .52;--dpp-ffgm-ch:255 255 255 / .4;--dpp-fgreen-ch:0 236 126;--dpp-famber-ch:245 142 58;--dpp-fred-ch:245 59 58;--dpp-fblue-ch:73 176 255;--dpp-fshadow:0 12px 32px rgba(0,0,0,0.42)}';
    const lightFallbacks = ':root[data-dpp-theme="light"]{--dpp-fbg-ch:255 255 255;--dpp-fbg2-ch:244 244 245;--dpp-finput-ch:252 252 252;--dpp-fborder-ch:0 0 0 / .08;--dpp-fborder2-ch:0 0 0 / .14;--dpp-ffg-ch:25 25 25;--dpp-ffg2-ch:25 25 25 / .56;--dpp-ffgm-ch:25 25 25 / .4;--dpp-fgreen-ch:0 165 88;--dpp-famber-ch:245 142 58;--dpp-fred-ch:245 59 58;--dpp-fblue-ch:49 124 255;--dpp-fshadow:0 12px 32px rgba(0,0,0,0.16)}';
    const tokens = ':root{--dpp-surface:rgb(var(--bg-elevated,var(--dpp-fbg-ch)));--dpp-surface-hover:rgb(var(--bg-elevated-2,var(--dpp-fbg2-ch)));--dpp-input-bg:rgb(var(--bg-ground,var(--bg-page,var(--dpp-finput-ch))));--dpp-border:rgb(var(--border-primary,var(--dpp-fborder-ch)));--dpp-border-strong:rgb(var(--border-strong,var(--dpp-fborder2-ch)));--dpp-fg:rgb(var(--text-primary,var(--dpp-ffg-ch)));--dpp-fg-2:rgb(var(--text-secondary,var(--dpp-ffg2-ch)));--dpp-fg-muted:rgb(var(--text-muted,var(--text-disabled,var(--dpp-ffgm-ch))));--dpp-shadow:var(--shadow-L3,var(--dpp-fshadow,0 12px 32px rgba(0,0,0,0.42)));--dpp-green:rgb(var(--text-green,var(--accent-green,var(--dpp-fgreen-ch))));--dpp-amber:rgb(var(--text-orange,var(--accent-orange,var(--dpp-famber-ch))));--dpp-red:rgb(var(--text-red,var(--accent-red,var(--dpp-fred-ch))));--dpp-blue:rgb(var(--text-accent-primary,var(--accent-blue,var(--dpp-fblue-ch))))}';
    const dock = '#devinpp-dock{position:fixed;top:45px;right:112px;z-index:9990;display:flex;align-items:stretch;height:28px;border-radius:8px;border:1px solid var(--dpp-border);background:var(--dpp-glass-bg);-webkit-backdrop-filter:var(--dpp-glass-blur);backdrop-filter:var(--dpp-glass-blur);box-shadow:0 1px 2px rgba(0,0,0,0.08),var(--dpp-glass-edge);font:500 12px/1 -apple-system,Inter,system-ui,sans-serif;color:var(--dpp-fg);text-shadow:var(--dpp-glass-text-shadow);overflow:hidden;user-select:none}'
      + '#devinpp-dock *{box-sizing:border-box;margin:0;padding:0}'
      + '#devinpp-dock .dpp-seg{display:flex;align-items:center;gap:5px;padding:0 9px;border:none;background:transparent;color:var(--dpp-fg-2);font:inherit;cursor:pointer;border-left:1px solid var(--dpp-border)}'
      + '#devinpp-dock .dpp-seg:first-child{border-left:none}'
      + '#devinpp-dock .dpp-seg:hover{background:var(--dpp-surface-hover);color:var(--dpp-fg)}'
      + '#devinpp-dock .dpp-seg.on{color:var(--dpp-fg);background:var(--dpp-surface-hover)}'
      + '#devinpp-dock .dpp-dot{width:6px;height:6px;border-radius:50%;background:var(--dpp-green);flex-shrink:0}'
      + '#devinpp-dock .dpp-dot.amber{background:var(--dpp-amber)}#devinpp-dock .dpp-dot.red{background:var(--dpp-red)}'
      + '#devinpp-dock .dpp-dot.offline{background:transparent;border:1.5px solid rgba(140,140,140,.85);box-sizing:border-box}'
      + '#devinpp-dock.offline{opacity:.55}'
      + '#devinpp-dock .dpp-quota{font-variant-numeric:tabular-nums;color:var(--dpp-fg)}'
      + '#devinpp-dock .dpp-badge{min-width:15px;height:15px;border-radius:99px;background:var(--dpp-amber);color:#fff;font-size:9.5px;font-weight:600;display:inline-flex;align-items:center;justify-content:center;padding:0 4px}'
      + '#devinpp-dock .dpp-cache{font-size:10px;color:var(--dpp-amber);font-variant-numeric:tabular-nums}'
      + '#devinpp-dock.collapsed{width:28px;justify-content:center;border-radius:8px}'
      + '#devinpp-dock.collapsed .dpp-seg{display:none}'
      + '#devinpp-dock.collapsed .dpp-collapse-only{display:flex!important;border-left:none;padding:0;width:28px;justify-content:center}';
    const popover = '#devinpp-cmd-palette{position:fixed;top:16%;left:50%;transform:translateX(-50%);width:min(560px,calc(100vw - 32px));max-height:min(560px,calc(100vh - 120px));z-index:100000;display:flex;flex-direction:column;border-radius:13px;border:1px solid var(--dpp-border-strong);background:var(--dpp-glass-bg);-webkit-backdrop-filter:var(--dpp-glass-blur);backdrop-filter:var(--dpp-glass-blur);box-shadow:var(--dpp-shadow),var(--dpp-glass-edge);font:13px/1.5 -apple-system,Inter,system-ui,sans-serif;color:var(--dpp-fg);text-shadow:var(--dpp-glass-text-shadow);overflow:hidden;user-select:none;-webkit-user-select:none}'
      + '#devinpp-cmd-palette *{box-sizing:border-box;margin:0;padding:0}'
      + '#devinpp-cmd-palette .dpp-p-head{display:flex;flex-direction:column;align-items:stretch;width:100%;padding:0;border-bottom:none}'
      + '#devinpp-cmd-palette .dpp-p-tab{flex:1;height:30px;border:none;background:transparent;color:var(--dpp-fg-muted);font:500 12px -apple-system,Inter;cursor:pointer;border-radius:7px 7px 0 0;border-bottom:2px solid transparent}'
      + '#devinpp-cmd-palette .dpp-p-tab:hover{color:var(--dpp-fg-2)}'
      + '#devinpp-cmd-palette .dpp-p-tab.on{color:var(--dpp-fg);border-bottom-color:var(--dpp-fg);font-weight:600}'
      + '#devinpp-cmd-palette .dpp-p-close{width:24px;height:24px;border:none;background:transparent;color:var(--dpp-fg-muted);cursor:pointer;font-size:14px;border-radius:6px;margin-bottom:2px}'
      + '#devinpp-cmd-palette .dpp-p-close:hover{background:var(--dpp-surface-hover);color:var(--dpp-fg)}'
      + '#devinpp-cmd-palette .dpp-p-search{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;padding:10px 12px;border-bottom:1px solid var(--dpp-border)}'
      + '#devinpp-cmd-palette .dpp-p-search input{flex:1;min-width:0;width:auto;border:none;background:transparent;color:var(--dpp-fg);font:14px -apple-system,Inter;padding:0;outline:none;box-shadow:none;user-select:text;-webkit-user-select:text}'
      + '#devinpp-cmd-palette .dpp-p-search .dpp-kbd{font:10px ui-monospace,Menlo,monospace;color:var(--dpp-fg-muted);background:var(--dpp-surface-hover);border-radius:4px;padding:1px 5px;flex-shrink:0}'
      + '#devinpp-cmd-palette .dpp-p-tabs{display:flex;gap:3px;width:100%;box-sizing:border-box;padding:6px 10px;border-bottom:1px solid var(--dpp-border)}'
      + '#devinpp-cmd-palette .dpp-p-tab2{height:22px;padding:0 10px;border:none;border-radius:6px;background:transparent;color:var(--dpp-fg-muted);font:500 11px -apple-system,Inter;cursor:pointer}'
      + '#devinpp-cmd-palette .dpp-p-tab2:hover{color:var(--dpp-fg-2)}'
      + '#devinpp-cmd-palette .dpp-p-tab2.on{background:var(--dpp-surface-hover);color:var(--dpp-fg);font-weight:600}'
      + '#devinpp-cmd-palette .dpp-navsel{background:var(--dpp-surface-hover) !important;outline:1px solid var(--dpp-border-strong)}'
      + '#devinpp-cmd-palette .dpp-task-row{display:flex;align-items:center;gap:8px;padding:7px 10px;border-bottom:1px solid var(--dpp-border);cursor:pointer}'
      + '#devinpp-cmd-palette .dpp-task-row:hover{background:var(--dpp-surface-hover)}'
      + '#devinpp-cmd-palette .dpp-task-tag{font:600 10px ui-monospace,Menlo,monospace;color:var(--dpp-blue);flex-shrink:0;width:34px}'
      + '#devinpp-cmd-palette .dpp-task-title{flex:1;min-width:0;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
      + '#devinpp-cmd-palette .dpp-task-status{height:19px;padding:0 8px;border-radius:999px;border:1px solid var(--dpp-border);background:transparent;color:var(--dpp-fg-muted);font:500 10px -apple-system,Inter;cursor:pointer;flex-shrink:0}'
      + '#devinpp-cmd-palette .dpp-task-status.st-in_progress{color:var(--dpp-blue);border-color:var(--dpp-blue)}'
      + '#devinpp-cmd-palette .dpp-task-status.st-review{color:var(--dpp-amber);border-color:var(--dpp-amber)}'
      + '#devinpp-cmd-palette .dpp-task-status.st-done{color:var(--dpp-green);border-color:var(--dpp-green)}'
      + '#devinpp-cmd-palette .dpp-task-prio{width:6px;height:6px;border-radius:50%;flex-shrink:0}'
      + '#devinpp-cmd-palette .dpp-quickadd{display:flex;gap:6px;padding:8px 10px;border-bottom:1px solid var(--dpp-border)}'
      + '#devinpp-cmd-palette .dpp-quickadd input{flex:1;font-size:12px;padding:4px 9px}'
      + '#devinpp-dock .dpp-tasks-chip{font-size:10px;color:var(--dpp-fg-muted);font-variant-numeric:tabular-nums}'
      + '#devinpp-dock .dpp-ram-chip{font-size:10px;color:var(--dpp-red);font-weight:600}'
      + '#devinpp-cmd-palette .dpp-p-foot{display:flex;gap:12px;padding:6px 12px;border-top:1px solid var(--dpp-border);font-size:10px;color:var(--dpp-fg-muted);flex-shrink:0}'
      + '#devinpp-cmd-palette .dpp-p-foot b{font-weight:600;color:var(--dpp-fg-2)}'
      + '#devinpp-cmd-palette .dpp-p-body{flex:1;overflow-y:auto;padding:10px 12px 14px;min-height:0;background:var(--dpp-inset-card)}'
      + '#devinpp-cmd-palette .dpp-card{border:1px solid var(--dpp-border);border-radius:9px;padding:9px 10px;margin-bottom:8px;background:var(--dpp-input-bg)}'
      + '#devinpp-cmd-palette .dpp-row{display:flex;align-items:center;gap:7px;padding:5px 0;border-bottom:1px solid var(--dpp-border)}'
      + '#devinpp-cmd-palette .dpp-row:last-child{border-bottom:none}'
      + '#devinpp-cmd-palette .dpp-btn{height:26px;padding:0 10px;border-radius:7px;border:1px solid var(--dpp-border);background:var(--dpp-surface);color:var(--dpp-fg-2);font:500 11.5px -apple-system,Inter;cursor:pointer;display:inline-flex;align-items:center;gap:4px}'
      + '#devinpp-cmd-palette .dpp-btn:hover{background:var(--dpp-surface-hover);color:var(--dpp-fg)}'
      + '#devinpp-cmd-palette .dpp-btn.primary{background:var(--dpp-fg);color:var(--dpp-surface);border-color:transparent;font-weight:600}'
      + '#devinpp-cmd-palette .dpp-btn.danger{color:var(--dpp-red)}'
      + '#devinpp-cmd-palette .dpp-chip{display:inline-flex;align-items:center;height:22px;padding:0 9px;border-radius:99px;border:1px solid var(--dpp-border);background:transparent;color:var(--dpp-fg-muted);font:500 11px -apple-system,Inter;cursor:pointer}'
      + '#devinpp-cmd-palette .dpp-chip:hover{color:var(--dpp-fg);background:var(--dpp-surface-hover)}'
      + '#devinpp-cmd-palette .dpp-chip.on{background:var(--dpp-fg);color:var(--dpp-surface);border-color:transparent;font-weight:600}'
      + '#devinpp-cmd-palette input,#devinpp-cmd-palette textarea,#devinpp-cmd-palette select{border:1px solid var(--dpp-border);border-radius:7px;background:var(--dpp-input-bg);color:var(--dpp-fg);font:12px -apple-system,Inter;padding:6px 8px;outline:none;width:100%;user-select:text;-webkit-user-select:text}'
      + '#devinpp-cmd-palette input:focus,#devinpp-cmd-palette textarea:focus{border-color:var(--dpp-border-strong)}'
      + '#devinpp-cmd-palette .dpp-label{font-size:10.5px;color:var(--dpp-fg-muted);margin-bottom:3px;display:block}'
      + '#devinpp-cmd-palette .dpp-muted{color:var(--dpp-fg-muted);font-size:11px}'
      + '#devinpp-cmd-palette .dpp-title{font-size:12.5px;font-weight:600;color:var(--dpp-fg)}'
      + '#devinpp-cmd-palette .dpp-slug{font-size:10px;padding:1px 7px;border-radius:99px;background:var(--dpp-surface-hover);color:var(--dpp-fg-muted);font-weight:600}'
      + '#devinpp-cmd-palette .dpp-toast{padding:6px 9px;border-radius:7px;font-size:11px;margin-top:6px}'
      + '#devinpp-cmd-palette .dpp-alert{padding:8px 10px;border-radius:8px;border:1px solid var(--dpp-amber);color:var(--dpp-amber);font-size:11px;margin-bottom:8px;line-height:1.45}'
      + '#devinpp-cmd-palette .dpp-quota-bar{height:4px;border-radius:99px;background:var(--dpp-surface-hover);overflow:hidden;margin-top:4px}'
      + '#devinpp-cmd-palette .dpp-quota-fill{height:100%;border-radius:99px;background:var(--dpp-green)}'
      + '#devinpp-cmd-palette .dpp-subtab{height:24px;padding:0 10px;border-radius:99px;border:1px solid var(--dpp-border);background:transparent;color:var(--dpp-fg-muted);font:500 11px -apple-system,Inter;cursor:pointer}'
      + '#devinpp-cmd-palette .dpp-subtab.on{background:var(--dpp-fg);color:var(--dpp-surface);border-color:transparent;font-weight:600}'
      + '#devinpp-cmd-palette ::-webkit-scrollbar{width:8px}#devinpp-cmd-palette ::-webkit-scrollbar-thumb{background:var(--dpp-surface-hover);border-radius:99px}'
      // spec motion: hover 1.01 / press 0.985 easeOut on interactive controls
      // only — dense rows and the navsel outline stay still. the whole block is
      // inside no-preference so prefers-reduced-motion locks every scale.
      + '@media (prefers-reduced-motion: no-preference){'
      + '#devinpp-dock .dpp-seg{transition:background-color .12s ease,color .12s ease,transform .14s ease-out}'
      + '#devinpp-dock .dpp-seg:hover{transform:scale(1.01)}'
      + '#devinpp-dock .dpp-seg:active{transform:scale(.985);transition-duration:.09s}'
      + '#devinpp-cmd-palette .dpp-btn,#devinpp-cmd-palette .dpp-chip,#devinpp-cmd-palette .dpp-subtab,#devinpp-cmd-palette .dpp-task-status,#devinpp-cmd-palette .dpp-p-tab2,#devinpp-cmd-palette .dpp-p-close{transition:transform .14s ease-out,background-color .12s ease,color .12s ease,border-color .12s ease}'
      + '#devinpp-cmd-palette .dpp-btn:hover,#devinpp-cmd-palette .dpp-chip:hover,#devinpp-cmd-palette .dpp-subtab:hover,#devinpp-cmd-palette .dpp-task-status:hover,#devinpp-cmd-palette .dpp-p-tab2:hover,#devinpp-cmd-palette .dpp-p-close:hover{transform:scale(1.01)}'
      + '#devinpp-cmd-palette .dpp-btn:active,#devinpp-cmd-palette .dpp-chip:active,#devinpp-cmd-palette .dpp-subtab:active,#devinpp-cmd-palette .dpp-task-status:active,#devinpp-cmd-palette .dpp-p-tab2:active,#devinpp-cmd-palette .dpp-p-close:active{transform:scale(.985);transition-duration:.09s}'
      + '}';
    const sidebarLight = !t.light ? '' : '[data-dpp-theme="light"] #devinpp-hud{color:rgba(24,24,26,0.82)!important;border-color:rgba(0,0,0,0.12)!important}'
      + '[data-dpp-theme="light"] #devinpp-hud *{color:rgba(24,24,26,0.72)!important;border-color:rgba(0,0,0,0.12)!important}'
      + '[data-dpp-theme="light"] #devinpp-hud div[style*="rgb(37,37,37)"],[data-dpp-theme="light"] #devinpp-hud div[style*="rgb(37, 37, 37)"]{background:rgba(0,0,0,0.045)!important}'
      + '[data-dpp-theme="light"] #devinpp-hud [style*="color: rgb(245, 59, 58)"]{color:#d92d20!important}'
      + '[data-dpp-theme="light"] #devinpp-hud [style*="color: rgb(217, 161, 60)"]{color:#b07d1e!important}'
      + '[data-dpp-theme="light"] #devinpp-hud [style*="color: rgb(0, 236, 126)"],[data-dpp-theme="light"] #devinpp-hud [style*="color: rgb(34, 197, 94)"]{color:#12a150!important}';
    el.textContent = darkFallbacks + lightFallbacks + tokens + glassVars + dock + popover + sidebarLight;
    return t;
  }
  // ---- tiny dom helpers (pure createElement/textContent everywhere) -------------
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function svgMark(size, color) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 128 128');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    const mk = (d) => {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', d);
      p.setAttribute('fill', color || 'currentColor');
      svg.appendChild(p);
    };
    mk('M44 17 63.3 28V50L44 61 24.7 50V28Z');
    mk('M44 67 63.3 78V100L44 111 24.7 100V78Z');
    mk('M87.5 42 106.8 53V75L87.5 86 68.2 75V53Z');
    return svg;
  }
  function short(t, n) { t = String(t == null ? '' : t); return t.length > n ? t.slice(0, n - 1) + '…' : t; }

  // ---- cloud data plane -------------------------------------------------
  // the renderer itself is authenticated: the shell's own telemetry URLs carry
  // the session token, and the same token authorizes app.devin.ai internal APIs
  // as a Bearer credential. verified endpoints:
  //   GET /api/billing/usage/session/devin-<uuid>  -> per-session acu/limit/overage
  //   GET /api/sessions/devin-<uuid>               -> title/status/activity
  //   GET /api/<org>/billing/quota/usage           -> org daily/weekly quota
  // fetches are fire-and-forget into window.__devinppCloud; the 3s reinjection
  // tick re-renders with whatever is cached, so nothing ever blocks rendering.
  const cloud = window.__devinppCloud = window.__devinppCloud || { token: null, sessions: {}, quota: null, quotaAt: 0, automations: [], automationsAt: 0 };
  if (!Array.isArray(cloud.automations)) cloud.automations = [];
  if (!Number.isFinite(cloud.automationsAt)) cloud.automationsAt = 0;
  function getToken() {
    if (cloud.token) return cloud.token;
    try {
      const urls = performance.getEntriesByType('resource').map((e) => e.name);
      const u = urls.find((n) => n.indexOf('userId=devin-session-token') >= 0);
      if (!u) return null;
      const m = u.match(/userId=(devin-session-token%24[^&%][^&]*?)(?:&|%3A)/);
      if (!m) return null;
      cloud.token = decodeURIComponent(m[1]);
    } catch (e) {}
    return cloud.token;
  }
  function cloudFetch(path, cb) {
    const token = getToken();
    if (!token) return;
    fetch('https://app.devin.ai/api/' + path, { headers: { authorization: 'Bearer ' + token } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d) cb(d); })
      .catch(() => {});
  }
  function localReadInit() {
    return { headers: { 'x-devinpp-token': String((cur && cur.localWriteToken) || '') } };
  }
  function localWriteInit(payload) {
    return {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-devinpp-token': String((cur && cur.localWriteToken) || '') },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    };
  }
  function diagnosticsState() {
    const diagState = window.__devinppDiagnostics = window.__devinppDiagnostics || {};
    if (!Array.isArray(diagState.queue)) diagState.queue = [];
    return diagState;
  }
  function flushDiagnostics() {
    const diagState = diagnosticsState();
    if (diagState.busy || !diagState.queue.length) return;
    diagState.busy = true;
    const item = diagState.queue[0];
    try {
      const port = (cur && cur.port) || (state && state.port) || 3426;
      const token = String((cur && cur.localWriteToken) || (state && state.localWriteToken) || '');
      let rateLimited = false;
      fetch('http://127.0.0.1:' + port + '/api/diagnostics/log', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-devinpp-token': token },
        body: JSON.stringify({ role: 'hud', event: item.event, detail: item.detail }),
      })
        .then((r) => {
          rateLimited = r.status === 429;
          if (r.ok || (r.status >= 400 && r.status < 500 && r.status !== 429)) diagState.queue.shift();
        })
        .catch(() => {})
        .finally(() => {
          diagState.busy = false;
          if (rateLimited && diagState.queue.length) setTimeout(flushDiagnostics, 300);
        });
    } catch (e) {
      diagState.busy = false;
    }
  }
  function diagnosticsLog(event, detail) {
    try {
      const diagState = diagnosticsState();
      diagState.queue.push({ event, detail: { ...(detail || {}), occurredAt: new Date().toISOString() } });
      if (diagState.queue.length > 20) diagState.queue.splice(0, diagState.queue.length - 20);
      flushDiagnostics();
    } catch (e) {}
  }
  function noteDaemonUnreachable(error) {
    const now = Date.now();
    const diagState = window.__devinppDiagnostics = window.__devinppDiagnostics || {};
    if (now - (diagState.unreachableAt || 0) < 60000) return;
    diagState.unreachableAt = now;
    diagnosticsLog('hud.daemon-unreachable', { error: String(error && error.message || error).slice(0, 180) });
  }
  function daemonFetch(url, init) {
    return fetch(url, init)
      .then((r) => { window.__devinppDaemonOkAt = Date.now(); flushDiagnostics(); return r; })
      .catch((e) => { noteDaemonUnreachable(e); throw e; });
  }
  function noteCommandFailed(path, error) {
    diagnosticsLog('hud.command-failed', { path: String(path || '').slice(0, 120), error: String(error && error.message || error).slice(0, 180) });
  }
  function queueNextPrompt(sessionId, prefill, onDone) {
    let text = typeof prefill === 'string' ? prefill.trim() : '';
    if (!text) text = String(prompt('输入要在当前回合结束后自动续跑的 prompt：') || '').trim();
    if (!text) return false;
    daemonFetch('http://127.0.0.1:' + (cur && cur.port || 3426) + '/api/chain/add', localWriteInit({ sessionId, prompt: text }))
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || ('HTTP ' + response.status));
        if (typeof onDone === 'function') onDone(null, body);
      })
      .catch((error) => {
        noteCommandFailed('/api/chain/add', error);
        if (typeof onDone === 'function') onDone(error);
        else alert('排队下轮失败：' + (error && error.message || error));
      });
    return true;
  }
  function completeCloudAction(port, payload) {
    return daemonFetch('http://127.0.0.1:' + port + '/api/cloud-actions/complete', localWriteInit(payload)).catch(() => {});
  }
  function pollCloudActions(port, org) {
    if (cloud.actionsBusy) return;
    const token = getToken();
    if (!token || !org) return;
    cloud.actionsBusy = true;
    daemonFetch('http://127.0.0.1:' + port + '/api/cloud-actions/pending', localReadInit())
      .then((r) => (r.ok ? r.json() : { actions: [] }))
      .then(async (d) => {
        for (const action of (d.actions || []).slice(0, 3)) {
          if (!action || action.kind !== 'automation-toggle') continue;
          try {
            const r = await fetch('https://app.devin.ai/api/' + org + '/automations/' + encodeURIComponent(action.automationId), {
              method: 'PUT',
              headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
              body: JSON.stringify({ enabled: action.enabled === true }),
            });
            const text = await r.text();
            if (r.ok) cloud.automationsAt = 0;
            let result = { status: r.status };
            if (r.ok) {
              try {
                const body = JSON.parse(text);
                result = { status: r.status, automationId: body.automation_id, enabled: body.enabled };
              } catch (e) {}
            }
            await completeCloudAction(port, { id: action.id, status: r.ok ? 'done' : 'failed', result, error: r.ok ? undefined : text });
          } catch (e) {
            await completeCloudAction(port, { id: action.id, status: 'failed', error: String(e && e.message || e).slice(0, 500) });
          }
        }
      })
      .catch(() => {})
      .finally(() => { cloud.actionsBusy = false; });
  }
  // ---- sidebar ground truth --------------------------------------------
  // identity comes from the sidebar itself: anchors carry real session uuids,
  // the row carries title/status/time. anything the DOM does not prove is not shown.
  function readSidebarSessions() {
    const out = [];
    const seen = new Set();
    document.querySelectorAll('a[href*="app.devin.ai/sessions/"]').forEach((a) => {
      const m = (a.getAttribute('href') || '').match(/sessions\\/([0-9a-f]{32})/);
      if (!m || seen.has(m[1])) return;
      seen.add(m[1]);
      const row = a.closest('li') || a.parentElement;
      const txt = ((row ? row.textContent : a.textContent) || '').replace(/\\s+/g, ' ').trim();
      const content = row ? row.querySelector('[data-slot="sidebar-menu-button-two-line-content"]') : null;
      const titleNode = content ? content.querySelector(':scope > div:first-child .truncate') : null;
      const statusLine = content ? content.querySelector('.text-12.text-text-secondary') : null;
      const accessibleStatus = statusLine ? statusLine.querySelector('.sr-only') : null;
      const shineStatus = statusLine ? (statusLine.querySelector('.ds-shine-overlay') || statusLine.querySelector('.ds-shine-sweep-content')) : null;
      const plainStatus = statusLine ? statusLine.querySelector('.truncate') : null;
      const clean = (node) => ((node && node.textContent) || '').replace(/\\s+/g, ' ').trim();
      out.push({
        uuid: m[1],
        rowText: txt.slice(0, 120),
        title: clean(titleNode).slice(0, 60),
        status: (clean(accessibleStatus) || clean(shineStatus) || clean(plainStatus)).slice(0, 40),
        el: row,
      });
    });
    return out;
  }
  // title heuristic: the row text is "Title status-or-time ..." — sidebar rows
  // put the title first; status words we recognise get stripped for display.
  function parseRow(rowText) {
    const statusMatch = rowText.match(/(Working|Failed|Blocked|Finished|Queued|Paused|\\d+\\/\\d+|\\d+ (hours?|minutes?|days?) ago|yesterday)/i);
    let title = rowText;
    let status = '';
    if (statusMatch) {
      title = rowText.slice(0, statusMatch.index).trim();
      status = rowText.slice(statusMatch.index).trim();
    }
    return { title: title.slice(0, 60), status: status.slice(0, 40) };
  }
  // ---- currently open session ------------------------------------------
  function openSessionUuid() {
    // the frontend fetches /api/sessions/devin-<uuid> only for the session it displays
    const entries = performance.getEntriesByType('resource').map((e) => e.name);
    const hits = entries.filter((n) => /\\/api\\/sessions\\/devin-[0-9a-f]{32}/.test(n));
    if (!hits.length) return null;
    const last = hits[hits.length - 1];
    const m = last.match(/sessions\\/devin-([0-9a-f]{32})/);
    return m ? m[1] : null;
  }
  // local sessions have no uuid in the page; the window title is "<session title> <folder>"
  function foregroundLocalSessionId() {
    const title = String(document.title || '').replace(/\\s+/g, ' ').trim();
    if (!title) return null;
    let best = null;
    let tied = false;
    for (const l of ((cur && cur.locals) || [])) {
      const t = String((l && l.title) || '').replace(/\\s+/g, ' ').trim();
      if (!t || (title !== t && title.indexOf(t + ' ') !== 0)) continue;
      if (best && t.length === best.t.length) { tied = true; continue; }
      if (!best || t.length > best.t.length) { best = { id: l.id, t }; tied = false; }
    }
    return best && !tied ? best.id : null;
  }
${RATE_LIMIT_NOTIFICATION_PARSER}
  // ---- desktop rate-limit notification plane ---------------------------
  function scanDesktopRateLimitNotification() {
    const port = (cur && cur.port) || 3426;
    const nodes = document.querySelectorAll('.notifications-toasts .notification-toast, .notifications-center .notification-list-item, [role="alert"], [class*="toast"], [class*="notification"]');
    const seenText = new Set();
    for (const node of nodes) {
      const text = String(node.textContent || '').replace(/\\s+/g, ' ').trim();
      const visible = node.getClientRects && node.getClientRects().length > 0;
      if (!visible || !text || text.length > 1200 || seenText.has(text)) continue;
      seenText.add(text);
      const nowScan = Date.now();
      const parsed = parseRateLimitNotificationText(text, nowScan);
      if (!parsed || !parsed.resetAt) continue;
      const signature = parsed.resetAt + '|' + parsed.text;
      const cache = window.__devinppRateLimitNotice = window.__devinppRateLimitNotice || {};
      if (cache[signature] && nowScan - cache[signature] < 60000) return;
      cache[signature] = nowScan;
      for (const key of Object.keys(cache)) if (nowScan - cache[key] > 3600000) delete cache[key];
      const payload = { resetAt: parsed.resetAt, text: parsed.text };
      const localId = foregroundLocalSessionId();
      if (localId) payload.sessionId = localId;
      const uuid = openSessionUuid();
      if (uuid) payload.sessionUuid = uuid;
      daemonFetch('http://127.0.0.1:' + port + '/api/desktop-rate-limit', localWriteInit(payload)).catch(() => {});
      return;
    }
  }
  // ---- cloud burn attribution ---------------------------------------------
  const burnCache = window.__devinppCloudBurn = window.__devinppCloudBurn || { at: 0, triedAt: 0, data: null, busy: false };
  if (!Number.isFinite(burnCache.triedAt)) burnCache.triedAt = 0;
    function getCloudBurn() { return burnCache.data || null; }
  function burnByUuidMap() {
    const out = {};
    const cb = burnCache.data || null;
    for (const burn of ((cb && cb.sessions) || [])) out[burn.uuid] = burn;
    return out;
  }
  function fmtBurnAcu(n) {
    return Number(n).toFixed(2).replace(/\\.00$/, '');
  }
  function burnSnapshotAge() {
    const cloudBurn = getCloudBurn();
    const minutes = cloudBurn && cloudBurn.snapshotAgeMinutes != null ? Number(cloudBurn.snapshotAgeMinutes) : Number.NaN;
    if (!Number.isFinite(minutes)) return '快照时间未知';
    if (minutes < 1) return '快照刚更新';
    if (minutes < 60) return '快照 ' + Math.round(minutes) + ' 分钟前';
    return '快照 ' + (minutes / 60).toFixed(1) + ' 小时前';
  }
  function fmtBurnHours(n) {
    if (!Number.isFinite(Number(n))) return '未知';
    if (n < 1) return (n === 0 ? 0 : Math.max(1, Math.round(n * 60))) + 'm';
    return Number(n).toFixed(1).replace(/\\.0$/, '') + 'h';
  }
  function quotaBurnInfo() {
    const cloudBurn = getCloudBurn();
    const burn = cloudBurn && cloudBurn.quotaBurn;
    if (!burn) return null;
    if (burn.decreased) return { label: '', title: '24h周额度: 官方计数重置/修正，未推断' };
    if (!(burn.deltaPercentage > 0)) return null;
    const projection = burn.projectedHoursToFull != null ? (burn.projectedHoursToFull === 0 ? '\\n线性估算已到期（不代表官方预测）' : '\\n线性估算约 ' + fmtBurnHours(burn.projectedHoursToFull) + ' 到 100%（不代表官方预测）') : '';
    return {
      label: ' · 24h+' + fmtBurnAcu(burn.deltaPercentage) + '点',
      title: '24h周额度: +' + fmtBurnAcu(burn.deltaPercentage) + '点 / 实观测 ' + burn.observedHours.toFixed(1) + 'h\\n速率 ' + fmtBurnAcu(burn.percentagePerHour) + '点/h' + projection,
    };
  }
  function burnTitle(uuid) {
    const burn = burnByUuidMap()[uuid];
    if (!burn) return '';
    if (burn.decreased) return '24h增量: 官方计数重置/修正，未推断';
    return '24h增量: +' + fmtBurnAcu(burn.deltaAcu) + ' ACU / 实观测 ' + burn.observedHours.toFixed(1) + 'h';
  }

  // ---- local model usage ---------------------------------------------------
  const usageCache = window.__devinppLocalUsage = window.__devinppLocalUsage || { at: 0, triedAt: 0, data: null, busy: false };
  if (!Number.isFinite(usageCache.triedAt)) usageCache.triedAt = 0;
    function getUsageRows() { const usageRows = (((usageCache.data || {}).modelUsage24h) || []).filter((row) => row && Number(row.input || 0) + Number(row.cache || 0) > 0); return usageRows; }
  function getAllUsageRows() { return (((usageCache.data || {}).modelUsage) || []).filter((row) => row && row.model !== 'unknown' && row.model !== 'unattributed' && Number(row.input || 0) + Number(row.cache || 0) > 0); }
  function usageChipTitle() {
    const usageRows = getUsageRows();
    const topUsage = usageRows[0] || null;
    if (!topUsage) return '';
    const lines = ['24h本地模型调用级观测 token（不是账单）'];
    for (const row of usageRows.slice(0, 3)) {
      const total = Number(row.input || 0) + Number(row.cache || 0);
      const official = row.free === true ? '官方免费' : row.free === false ? '官方付费' : '目录未知';
      lines.push(row.label + ' · ' + official + ' · ' + row.turns + ' 调用\\ninput ' + fmtStatusNum(row.input || 0) + ' · output ' + fmtStatusNum(row.output || 0) + ' · cache ' + fmtStatusNum(row.cache || 0) + ' · input+cache ' + fmtStatusNum(total));
    }
    if (usageRows.length > 3) lines.push('其余 ' + (usageRows.length - 3) + ' 个模型见控制台');
    return lines.join('\\n');
  }
  function zeroUsageChipTitle() {
    const lines = ['24h本地无模型调用（不是账单）'];
    const allRows = getAllUsageRows();
    if (allRows[0]) {
      const row = allRows[0];
      lines.push('历史累计最高: ' + row.label + ' · input+cache ' + fmtStatusNum(Number(row.input || 0) + Number(row.cache || 0)) + '；完整明细见控制台');
    }
    return lines.join('\\n');
  }


  // ---- runtime state glue -------------------------------------------------
  let cur = {};
  window.__devinppPasteFixState = cur;
  window.__devinppCmdPaletteState = cur;
  function fmtStatusNum(n) { return n >= 1000 ? (n / 1000).toFixed(1).replace(/\\.0$/, '') + 'k' : String(n); }
  function commandPort() {
    return (window.__devinppCmdPaletteState && window.__devinppCmdPaletteState.port) || (cur && cur.port) || 3426;
  }
  function commandFeedback(text, color) {
    window.__devinppFeedback = { text, color, at: Date.now() };
    const palette = document.querySelector('#devinpp-cmd-palette');
    if (!palette || palette.style.display === 'none') return;
    const statusEl = palette.querySelector('[data-role="status"]');
    if (statusEl) {
      statusEl.textContent = text;
      statusEl.style.color = color || 'var(--dpp-fg-muted)';
      statusEl.style.display = text ? 'block' : 'none';
    }
  }
  function postPaletteCommand(path, payload, label) {
    commandFeedback(label + ' 执行中…', '#d9a13c');
    daemonFetch('http://127.0.0.1:' + commandPort() + path, localWriteInit(payload))
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error || ('HTTP ' + r.status));
        commandFeedback(label + ' 完成', '#00ec7e');
        if (commandPaletteOpen()) renderCommandPalette();
      })
      .catch((e) => { noteCommandFailed(path, e); commandFeedback(label + ' 失败: ' + String(e && e.message || e).slice(0, 160), '#f53b3a'); });
  }
  // ---- palette data plane: cli-bridge / prompts / tasks -------------------
  function paletteData() {
    window.__devinppPaletteData = window.__devinppPaletteData || { cli: null, cliAt: 0, prompts: null, promptsAt: 0, tasks: null, tasksAt: 0 };
    return window.__devinppPaletteData;
  }
  function paletteFetch(key, path, apply) {
    const data = paletteData();
    if (data[key] && Date.now() - data[key + 'At'] < 8000) { apply(data[key]); return; }
    daemonFetch('http://127.0.0.1:' + commandPort() + path, localReadInit())
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        data[key] = d;
        data[key + 'At'] = Date.now();
        if (commandPaletteOpen()) apply(d);
      })
      .catch(() => {});
  }
  function palettePost(path, payload, label, refreshKey) {
    commandFeedback(label + ' 执行中…', '#d9a13c');
    daemonFetch('http://127.0.0.1:' + commandPort() + path, localWriteInit(payload))
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error || ('HTTP ' + r.status));
        commandFeedback(label + ' 完成', '#00ec7e');
        const data = paletteData();
        if (refreshKey) { data[refreshKey] = null; data[refreshKey + 'At'] = 0; }
        if (commandPaletteOpen()) renderCommandPalette();
      })
      .catch((e) => { noteCommandFailed(path, e); commandFeedback(label + ' 失败: ' + String(e && e.message || e).slice(0, 160), '#f53b3a'); });
  }
  // ---- slate-safe composer engine ------------------------------------------
  // devin desktop 3.x uses a slate.js editor: [data-input-container]
  // [data-devin-input-box][contenteditable]. NEVER assign textContent/html directly
  // on it (that corrupts slate's internal model); always paste through slate's
  // own transaction pipeline so Cmd+Z undo works.
  function insideDevinppUi(node) {
    for (let n = node; n; n = n.parentNode) {
      if (!n.getAttribute) return false;
      const id = n.getAttribute && n.getAttribute('id');
      if (id === 'devinpp-dock' || id === 'devinpp-cmd-palette') return true;
      if (n.hasAttribute && n.hasAttribute('data-devinpp-ext')) return true;
    }
    return false;
  }
  function collectDeep(root, selector, out) {
    out = out || [];
    if (!root) return out;
    try {
      const matches = root.querySelectorAll ? root.querySelectorAll(selector) : [];
      for (const m of matches) out.push(m);
      const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for (const node of all) {
        if (node.shadowRoot) collectDeep(node.shadowRoot, selector, out);
      }
    } catch (e) {}
    return out;
  }
  function composerVisible(el) {
    if (!el || insideDevinppUi(el)) return false;
    const r = el.getBoundingClientRect();
    if (!r || r.width <= 80 || r.height < 16) return false;
    if (r.bottom < 0 || r.top > (window.innerHeight || 800)) return false;
    return true;
  }
  function findDevinComposer() {
    const p1 = collectDeep(document, '[data-input-container] [data-devin-input-box][contenteditable="true"]')
      .filter((el) => composerVisible(el) && !(el.closest && el.closest('[data-thread-composer]')));
    if (p1.length) return p1[0];
    const p2 = collectDeep(document, '[data-devin-input-box][contenteditable="true"], [data-devin-input-box] [contenteditable="true"]')
      .filter(composerVisible);
    if (p2.length) return p2[0];
    const p3 = collectDeep(document, 'textarea, [contenteditable="true"]').filter(composerVisible);
    if (!p3.length) return null;
    p3.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom);
    return p3[0];
  }
  function readComposerText(el) {
    if (!el) return '';
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return String(el.value || '');
    return String(el.textContent || '');
  }
  function insertIntoComposer(text, opts) {
    opts = opts || {};
    const composer = findDevinComposer();
    if (!composer) {
      try { if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text); } catch (e) {}
      commandFeedback('已复制到剪贴板 · 在输入框按 ⌘V 粘贴', '#d9a13c');
      return false;
    }
    let ok = false;
    if (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') {
      // path A: textarea/input — use the native value setter so react's
      // _valueTracker registers the change.
      try { composer.focus(); } catch (e) {}
      const proto = composer.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      const start = composer.selectionStart != null ? composer.selectionStart : String(composer.value).length;
      const end = composer.selectionEnd != null ? composer.selectionEnd : start;
      const before = String(composer.value || '');
      const next = opts.replace ? text : before.slice(0, start) + text + before.slice(end);
      if (desc && desc.set) desc.set.call(composer, next);
      else composer.value = next;
      try {
        const caret = opts.replace ? text.length : start + text.length;
        composer.setSelectionRange(caret, caret);
      } catch (e) {}
      composer.dispatchEvent(new Event('input', { bubbles: true }));
      ok = true;
    } else {
      // path B: slate.js / contenteditable — paste through slate's transaction.
      try { composer.focus({ preventScroll: true }); } catch (e) { try { composer.focus(); } catch (e2) {} }
      try {
        const sel = window.getSelection && window.getSelection();
        if (sel) {
          const anchorInside = sel.anchorNode && (composer.contains(sel.anchorNode) || composer === sel.anchorNode);
          if (opts.replaceSlashPrefix) {
            const range = document.createRange();
            range.selectNodeContents(composer);
            sel.removeAllRanges();
            sel.addRange(range);
          } else if (!anchorInside) {
            let leaf = composer.querySelector('[data-slate-string]') || null;
            if (!leaf) {
              const walker = document.createTreeWalker(composer, NodeFilter.SHOW_TEXT);
              let lastText = null;
              while (walker.nextNode()) lastText = walker.currentNode;
              leaf = lastText || composer;
            }
            const range = document.createRange();
            const target = leaf.nodeType === 3 ? leaf : leaf;
            const len = target.nodeType === 3 ? (target.nodeValue || '').length : target.childNodes.length;
            try {
              range.setStart(target, len);
              range.collapse(true);
              sel.removeAllRanges();
              sel.addRange(range);
            } catch (e) {
              const r2 = document.createRange();
              r2.selectNodeContents(composer);
              r2.collapse(false);
              sel.removeAllRanges();
              sel.addRange(r2);
            }
          }
        }
      } catch (e) {}
      try {
        const dt = new DataTransfer();
        dt.setData('text/plain', text);
        const pasteEv = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
        pasteEv.__devinppSynthetic = true;
        composer.dispatchEvent(pasteEv);
        ok = pasteEv.defaultPrevented === true || String(composer.textContent || '').includes(text.slice(0, 24));
      } catch (e) { ok = false; }
      if (!ok) {
        // fallback for plain contenteditable (test harnesses): native undoable command
        try { ok = document.execCommand('insertText', false, text) === true; } catch (e) { ok = false; }
      }
    }
    if (ok) {
      commandFeedback('已填入输入框 · 检查后可发送', '#00ec7e');
      closeCommandPalette();
    } else {
      try { if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text); } catch (e) {}
      commandFeedback('已复制到剪贴板 · 在输入框按 ⌘V 粘贴', '#d9a13c');
    }
    return ok;
  }
  function expandPresetAndInsert(slug, argsText, replaceSlashPrefix) {
    commandFeedback('展开模板 /pp:' + slug + ' …', '#d9a13c');
    daemonFetch('http://127.0.0.1:' + commandPort() + '/api/prompts/expand', localWriteInit({ preset: slug, args: argsText }))
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok || !body.ok) throw new Error(body.error || (body.missing ? '缺少命名参数: ' + body.missing.join(', ') : 'expand failed'));
        insertIntoComposer(body.text, { replaceSlashPrefix: replaceSlashPrefix === true });
      })
      .catch((e) => { noteCommandFailed('/api/prompts/expand', e); commandFeedback('模板展开失败: ' + String(e && e.message || e).slice(0, 140), '#f53b3a'); });
  }
  function installComposerExpandHook() {
    if (typeof window.addEventListener !== 'function') return;
    const prev = window.__devinppComposerHookHandler;
    if (typeof prev === 'function') { try { window.removeEventListener('keydown', prev, true); } catch (e) {} }
    const handler = (event) => {
      if (staleGeneration()) return;
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || String(event.key || '') !== 'Enter') return;
      const composer = findDevinComposer();
      if (!composer) return;
      const text = readComposerText(composer);
      const m = /^\\/pp:([a-z0-9][a-z0-9-]{0,60})\\s*([\\s\\S]*)$/i.exec(text.trim());
      if (!m) return;
      event.preventDefault();
      event.stopPropagation();
      expandPresetAndInsert(m[1].toLowerCase(), m[2] || '', true);
    };
    window.__devinppComposerHookHandler = handler;
    window.addEventListener('keydown', handler, true);
  }

  // ---- dock + popover shell -------------------------------------------------
  function dockCollapsed() {
    try { return localStorage.getItem('devinpp:dock-collapsed') === '1'; } catch (e) { return false; }
  }
  function ensureDock() {
    let dock = document.getElementById('devinpp-dock');
    if (dock) return dock;
    dock = document.createElement('div');
    dock.id = 'devinpp-dock';
    dock.setAttribute('data-devinpp-ext', 'dock');
    const segStatus = document.createElement('button');
    segStatus.type = 'button';
    segStatus.className = 'dpp-seg';
    segStatus.setAttribute('data-dpp-tab', 'status');
    segStatus.title = 'Devin++ 状态与 session 控制（点击查看）';
    const dot = document.createElement('span');
    dot.className = 'dpp-dot';
    dot.setAttribute('data-role', 'dot');
    const quota = document.createElement('span');
    quota.className = 'dpp-quota';
    quota.setAttribute('data-role', 'quota');
    quota.textContent = '···';
    const badge = document.createElement('span');
    badge.className = 'dpp-badge';
    badge.setAttribute('data-role', 'badge');
    badge.style.display = 'none';
    const cache = document.createElement('span');
    cache.className = 'dpp-cache';
    cache.setAttribute('data-role', 'cache');
    cache.style.display = 'none';
    segStatus.appendChild(dot);
    segStatus.appendChild(quota);
    segStatus.appendChild(badge);
    segStatus.appendChild(cache);
    // H2 whisper dock: ONE quiet pill — [● 87%] (+ · N任务 chip + ⚠ RAM chip) opening
    // the centered command palette; prompt/enhance duplication inside Desktop is gone
    const tasksChip = document.createElement('span');
    tasksChip.className = 'dpp-tasks-chip';
    tasksChip.setAttribute('data-role', 'tasks');
    tasksChip.style.display = 'none';
    const ramChip = document.createElement('span');
    ramChip.className = 'dpp-ram-chip';
    ramChip.setAttribute('data-role', 'ram');
    ramChip.textContent = '⚠RAM';
    ramChip.style.display = 'none';
    segStatus.appendChild(tasksChip);
    segStatus.appendChild(ramChip);
    segStatus.id = 'devinpp-cmd-btn';
    segStatus.title = 'Devin++ 命令面板 (⌘⇧K) — 模板 / 任务 / 状态与动作';
    const segCollapse = document.createElement('button');
    segCollapse.type = 'button';
    segCollapse.className = 'dpp-seg dpp-collapse-only';
    segCollapse.setAttribute('data-role', 'collapse');
    segCollapse.title = '折叠 / 展开 Devin++ dock';
    segCollapse.style.display = 'none';
    segCollapse.appendChild(svgMark(13));
    const segChevron = document.createElement('button');
    segChevron.type = 'button';
    segChevron.className = 'dpp-seg';
    segChevron.setAttribute('data-role', 'chevron');
    segChevron.title = '折叠 Devin++ dock';
    segChevron.textContent = '‹';
    segChevron.style.padding = '0 6px';
    segStatus.onclick = (ev) => { ev.stopPropagation(); toggleCommandPalette(); };
    const applyCollapsed = () => {
      const c = dockCollapsed();
      dock.classList.toggle('collapsed', c);
      segCollapse.style.display = c ? 'flex' : 'none';
      segChevron.style.display = c ? 'none' : 'flex';
    };
    segChevron.onclick = (ev) => {
      ev.stopPropagation();
      try { localStorage.setItem('devinpp:dock-collapsed', '1'); } catch (e) {}
      applyCollapsed();
    };
    segCollapse.onclick = (ev) => {
      ev.stopPropagation();
      try { localStorage.setItem('devinpp:dock-collapsed', '0'); } catch (e) {}
      applyCollapsed();
    };
    dock.appendChild(segStatus);
    dock.appendChild(segChevron);
    dock.appendChild(segCollapse);
    applyCollapsed();
    document.body.appendChild(dock);
    return dock;
  }
  function updateDock() {
    const dock = document.getElementById('devinpp-dock');
    if (!dock) return;
    const dot = dock.querySelector('[data-role="dot"]');
    const quotaEl = dock.querySelector('[data-role="quota"]');
    const badgeEl = dock.querySelector('[data-role="badge"]');
    const cacheEl = dock.querySelector('[data-role="cache"]');
    const cloudQ = window.__devinppCloud && window.__devinppCloud.quota;
    const stateQ = cur && cur.officialCloud && cur.officialCloud.quota;
    // daemon-side fallback: read /api/cloud throttled when neither desktop scraping
    // nor the injected state carries the quota yet (first paint, harness, fresh boot)
    const cloudRead = window.__devinppCloudRead = window.__devinppCloudRead || { at: 0, pct: null, busy: false };
    if (!cloudQ && !(stateQ && typeof stateQ.weekly_percentage === 'number') && !document.hidden && !cloudRead.busy && Date.now() - cloudRead.at > 30000) {
      cloudRead.busy = true;
      daemonFetch('http://127.0.0.1:' + commandPort() + '/api/cloud', localReadInit())
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          const p = d && d.quota && typeof d.quota.weekly_percentage === 'number' ? d.quota.weekly_percentage : null;
          if (p != null) { cloudRead.pct = p; updateDock(); }
        })
        .catch(() => {})
        .finally(() => { cloudRead.at = Date.now(); cloudRead.busy = false; });
    }
    // offline detection: the daemon pushes applyState every ~3s; if pushes stop
    // landing for 10s the daemon is dead/unreachable — surface it on the pill.
    const pushAt = Number(window.__devinppStatePushAt || 0);
    const offline = pushAt > 0 && (Date.now() - pushAt) > 10000;
    dock.classList.toggle('offline', offline);
    const pillBtn = dock.querySelector('#devinpp-cmd-btn');
    if (pillBtn) pillBtn.title = offline
      ? 'Devin++ 守护进程未连接 — HUD 状态已停止更新（显示的是最后一次缓存）'
      : 'Devin++ 命令面板 (⌘⇧K) — 模板 / 任务 / 状态与动作';
    const pct = cloudQ && typeof cloudQ.weekly_percentage === 'number' ? cloudQ.weekly_percentage : (stateQ && typeof stateQ.weekly_percentage === 'number' ? stateQ.weekly_percentage : cloudRead.pct);
    if (quotaEl) quotaEl.textContent = offline ? '离线' : (pct != null ? '周 ' + pct + '%' : '空闲');
    const localsList = Array.isArray(cur.locals) ? cur.locals : [];
    const attentionStatuses = ['waiting_question', 'waiting_permission', 'needs_rescue'];
    let waiting = 0;
    let doom = false;
    let ramWarn = false;
    for (const l of localsList) {
      if (!l) continue;
      const st = l.assessment && l.assessment.status;
      if (attentionStatuses.indexOf(st) >= 0) waiting++;
      if (l.liveHook && l.liveHook.doomLoop && l.liveHook.doomLoop.active) doom = true;
    }
    const rh = cur.runtimeHealth || {};
    const devinApp = rh.devinApp || {};
    if (devinApp.ramWarning === true || devinApp.status === 'ram_warning') ramWarn = true;
    if (badgeEl) {
      if (waiting > 0) {
        badgeEl.textContent = waiting + '待';
        badgeEl.style.display = 'inline-flex';
      } else {
        badgeEl.style.display = 'none';
      }
    }
    if (dot) {
      dot.classList.remove('amber', 'red', 'offline');
      if (offline) dot.classList.add('offline');
      else if (ramWarn || doom) dot.classList.add('red');
      else if (waiting > 0) dot.classList.add('amber');
    }
    const tasksChipEl = dock.querySelector('[data-role="tasks"]');
    if (tasksChipEl) {
      const openCount = Array.isArray(window.__devinppTasksCache) ? window.__devinppTasksCache.filter((t) => t && t.status !== 'done').length : 0;
      if (openCount > 0) {
        tasksChipEl.textContent = '· ' + openCount + '任务';
        tasksChipEl.style.display = 'inline';
      } else {
        tasksChipEl.style.display = 'none';
      }
    }
    const ramChipEl = dock.querySelector('[data-role="ram"]');
    if (ramChipEl) ramChipEl.style.display = ramWarn ? 'inline' : 'none';
    if (cacheEl) {
      const prime = localsList.find((l) => l && l.assessment && l.assessment.status === 'working') || localsList[0] || null;
      let hotSec = null;
      if (prime) {
        const nowSec = Math.floor(Date.now() / 1000);
        const lastAt = Number(prime.last_node_at || prime.last_activity_at || 0);
        if (lastAt) {
          const remaining = 300 - (nowSec - lastAt);
          if (remaining > 0 && remaining < 300) hotSec = remaining;
        }
      }
      if (hotSec != null) {
        cacheEl.textContent = '缓存 ' + Math.max(1, Math.round(hotSec / 60)) + 'm';
        cacheEl.style.display = 'inline';
        cacheEl.title = '上下文缓存保温倒计时（到点未活动即冷却）';
      } else {
        cacheEl.style.display = 'none';
      }
    }
  }
  // ---- popover ----------------------------------------------------------------
  const CMD_PALETTE_SELECTOR = '#devinpp-cmd-palette';
  function ensureCommandPalette() {
    let palette = document.querySelector(CMD_PALETTE_SELECTOR);
    if (palette) return palette;
    palette = document.createElement('div');
    palette.id = 'devinpp-cmd-palette';
    palette.setAttribute('data-devinpp-ext', 'palette');
    palette.style.display = 'none';
    const head = document.createElement('div');
    head.className = 'dpp-p-head';
    // raycast-grade search row
    const searchRow = document.createElement('div');
    searchRow.className = 'dpp-p-search';
    const kbdHint = document.createElement('span');
    kbdHint.className = 'dpp-kbd';
    kbdHint.textContent = '⌘⇧K';
    const searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.placeholder = '搜索模板、任务或动作…';
    searchInput.setAttribute('data-role', 'search');
    searchInput.oninput = () => {
      window.__devinppPalQuery = searchInput.value || '';
      window.__devinppPalSel = 0;
      renderCommandPalette(true);
    };
    searchInput.onkeydown = (ev) => {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        movePalSelection(ev.key === 'ArrowDown' ? 1 : -1);
      } else if (ev.key === 'Enter') {
        ev.preventDefault();
        execPalSelection();
      }
    };
    const closeBtn2 = document.createElement('button');
    closeBtn2.type = 'button';
    closeBtn2.className = 'dpp-p-close';
    closeBtn2.textContent = '×';
    closeBtn2.title = '关闭 (Esc)';
    closeBtn2.onclick = (ev) => { ev.stopPropagation(); closeCommandPalette(); };
    searchRow.appendChild(kbdHint);
    searchRow.appendChild(searchInput);
    searchRow.appendChild(closeBtn2);
    head.appendChild(searchRow);
    // 4 crisp filter tabs
    const tabsRow = document.createElement('div');
    tabsRow.className = 'dpp-p-tabs';
    for (const def of [['all', '全部'], ['prompts', '模板 /pp'], ['tasks', '任务 T-N'], ['status', '状态与动作']]) {
      const tabBtn = document.createElement('button');
      tabBtn.type = 'button';
      tabBtn.className = 'dpp-p-tab2';
      tabBtn.setAttribute('data-role', 'tab');
      tabBtn.setAttribute('data-tab', def[0]);
      tabBtn.textContent = def[1];
      tabBtn.onclick = (ev) => {
        ev.stopPropagation();
        window.__devinppPaletteTab = def[0];
        window.__devinppPalSel = 0;
        renderCommandPalette();
      };
      tabsRow.appendChild(tabBtn);
    }
    head.appendChild(tabsRow);
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'dpp-p-close';
    closeBtn.textContent = '×';
    closeBtn.title = '关闭 (Esc)';
    closeBtn.style.display = 'none';
    const body = document.createElement('div');
    body.className = 'dpp-p-body';
    body.setAttribute('data-role', 'list');
    const status = document.createElement('div');
    status.className = 'dpp-toast';
    status.setAttribute('data-role', 'status');
    status.style.display = 'none';
    const foot = document.createElement('div');
    foot.className = 'dpp-p-foot';
    for (const hint of [['↑↓', '选择'], ['↵', '填入/执行'], ['tab', '切换'], ['esc', '关闭']]) {
      const item = document.createElement('span');
      const kb = document.createElement('b');
      kb.textContent = hint[0];
      item.appendChild(kb);
      const lbl = document.createElement('span');
      lbl.textContent = ' ' + hint[1];
      item.appendChild(lbl);
      foot.appendChild(item);
    }
    palette.appendChild(head);
    palette.appendChild(body);
    palette.appendChild(status);
    palette.appendChild(foot);
    document.body.appendChild(palette);
    return palette;
  }
  function commandPaletteOpen() {
    const palette = document.querySelector(CMD_PALETTE_SELECTOR);
    return !!(palette && palette.style.display !== 'none');
  }
  function openCommandPalette(tab) {
    const palette = ensureCommandPalette();
    if (tab) window.__devinppPaletteTab = tab;
    if (!window.__devinppPaletteTab) window.__devinppPaletteTab = 'all';
    palette.style.display = 'flex';
    installDismissal();
    window.__devinppPalSel = 0;
    renderCommandPalette();
    fetchTasksIntoCache();
    const si = palette.querySelector('[data-role="search"]');
    if (si) setTimeout(() => { try { si.focus(); } catch (e) {} }, 30);
  }
  function closeCommandPalette() {
    const palette = document.querySelector(CMD_PALETTE_SELECTOR);
    if (palette) palette.style.display = 'none';
  }
  function toggleCommandPalette() {
    if (commandPaletteOpen()) closeCommandPalette();
    else openCommandPalette();
  }
  function togglePopoverTab(tab) {
    if (commandPaletteOpen() && window.__devinppPaletteTab === tab) closeCommandPalette();
    else openCommandPalette(tab);
  }
  // bulletproof click-outside + Escape dismissal, rebound per generation.
  function installDismissal() {
    if (typeof window.addEventListener !== 'function') return;
    const prev = window.__devinppDismissalHandler;
    if (typeof prev === 'function') {
      try { window.removeEventListener('pointerdown', prev, true); } catch (e) {}
      try { window.removeEventListener('mousedown', prev, true); } catch (e) {}
    }
    const outsideHandler = (event) => {
      if (staleGeneration()) return;
      if (!commandPaletteOpen()) return;
      const palette = document.querySelector(CMD_PALETTE_SELECTOR);
      const dock = document.getElementById('devinpp-dock');
      if (!palette) return;
      const path = event.composedPath ? event.composedPath() : [event.target];
      for (const node of path) {
        if (node === palette || node === dock) return;
      }
      closeCommandPalette();
    };
    window.__devinppDismissalHandler = outsideHandler;
    window.addEventListener('pointerdown', outsideHandler, true);
    window.addEventListener('mousedown', outsideHandler, true);
  }
  function installTasksPolling() {
    const prev = window.__devinppTasksPoller;
    if (prev) { try { window.clearInterval(prev); } catch (e) {} }
    if (window.__devinppTasksPoller === prev) window.__devinppTasksPoller = null;
    fetchTasksIntoCache();
    if (typeof window.setInterval === 'function') {
      const timer = window.setInterval(() => {
        if (staleGeneration()) {
          try { window.clearInterval(timer); } catch (e) {}
          if (window.__devinppTasksPoller === timer) window.__devinppTasksPoller = null;
          return;
        }
        if (document.hidden) return;
        fetchTasksIntoCache();
      }, 45000);
      window.__devinppTasksPoller = timer;
    }
  }
  function installCommandPaletteHotkey() {
    if (typeof window.addEventListener !== 'function') return;
    const prev = window.__devinppCmdPaletteHandler;
    if (typeof prev === 'function') { try { window.removeEventListener('keydown', prev, true); } catch (e) {} }
    const handler = (event) => {
      if (staleGeneration()) return;
      const key = String(event.key || '').toLowerCase();
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && key === 'k') {
        event.preventDefault();
        event.stopPropagation();
        toggleCommandPalette();
      } else if (key === 'escape' && commandPaletteOpen()) {
        event.preventDefault();
        closeCommandPalette();
      } else if (key === 'tab' && commandPaletteOpen()) {
        const order = ['all', 'prompts', 'tasks', 'status'];
        const cur2 = order.indexOf(window.__devinppPaletteTab || 'all');
        window.__devinppPaletteTab = order[(cur2 + 1) % order.length];
        window.__devinppPalSel = 0;
        event.preventDefault();
        event.stopPropagation();
        renderCommandPalette();
      }
    };
    window.__devinppCmdPaletteHandler = handler;
    window.addEventListener('keydown', handler, true);
  }
  // shared palette building blocks
  function paletteMiniBtn(label, onClick, opts) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    btn.className = 'dpp-chip' + (opts && opts.primary ? ' on' : '');
    btn.onclick = (event) => { event.stopPropagation(); onClick(); };
    return btn;
  }
  function paletteCard(titleText) {
    const card = document.createElement('div');
    card.className = 'dpp-card';
    if (titleText) card.appendChild(el('div', 'dpp-title', titleText));
    return card;
  }
  function paletteNote(text) {
    const n = el('div', 'dpp-muted', text);
    n.style.whiteSpace = 'pre-wrap';
    n.style.wordBreak = 'break-all';
    n.style.lineHeight = '1.5';
    return n;
  }
  function paletteRow(title, detail, onClick, accent) {
    const row = document.createElement('button');
    row.type = 'button';
    row.setAttribute('data-nav', '1');
    row.style.cssText = 'display:flex;align-items:center;gap:9px;width:100%;box-sizing:border-box;padding:8px 9px;border:0;border-radius:9px;background:transparent;color:var(--dpp-fg);font:12px/1.35 Inter,-apple-system,system-ui,sans-serif;text-align:left;cursor:pointer;';
    row.onmouseenter = () => { row.style.background = 'var(--dpp-surface-hover)'; };
    row.onmouseleave = () => { row.style.background = 'transparent'; };
    const dotEl = document.createElement('span');
    dotEl.style.cssText = 'width:6px;height:6px;border-radius:50%;flex-shrink:0;background:' + (accent || 'var(--dpp-fg-muted)') + ';';
    const bodyEl = document.createElement('span');
    bodyEl.style.cssText = 'flex:1;min-width:0;display:flex;flex-direction:column;gap:1px;';
    const titleEl = document.createElement('span');
    titleEl.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:550;';
    titleEl.textContent = title;
    const detailEl = document.createElement('span');
    detailEl.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dpp-fg-2);font-size:11px;';
    detailEl.textContent = detail || '';
    bodyEl.appendChild(titleEl);
    bodyEl.appendChild(detailEl);
    row.appendChild(dotEl);
    row.appendChild(bodyEl);
    row.onclick = (event) => { event.stopPropagation(); onClick(); };
    return row;
  }
  function paletteSection(text) {
    const node = document.createElement('div');
    node.style.cssText = 'padding:9px 4px 3px;font-size:10px;letter-spacing:0.08em;color:var(--dpp-fg-muted);font-weight:650;';
    node.textContent = text;
    return node;
  }

  // ---- status view: session control center -----------------------------------
  function rescueInfoFor(id) {
    const hudQueue = (cur && cur.queue) || [];
    const hudDispatching = (cur && cur.dispatching) || [];
    const items = hudQueue.filter((q) => q && q.sessionId === id);
    if (!items.length) return null;
    const pending = items.filter((q) => q.state === 'pending').sort((a, b) => String(a.dueAt || '').localeCompare(String(b.dueAt || '')))[0] || null;
    const running = hudDispatching.indexOf(id) >= 0;
    if (pending && pending.promptStartedAt) return { kind: 'running', label: '续跑中', color: '#d9a13c', title: '恢复 prompt 已发送给模型，无法撤回；正在等待本轮完成。' };
    if (pending) {
      const dueMs = Date.parse(pending.dueAt || '');
      const due = Number.isFinite(dueMs) ? new Date(dueMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '现在';
      const waitingProbe = Number.isFinite(dueMs) && dueMs > Date.now();
      const label = running ? '续跑准备中' : waitingProbe ? '续跑排队 ' + due : '待探测续跑';
      return { kind: 'pending', label, color: '#d9a13c', title: '恢复 prompt 仍在持久队列；取消可阻止尚未发送的 prompt，已发送给模型的 prompt 无法撤回。优先级 P' + (pending.priority || 50) + (pending.reason ? '\\n原因: ' + pending.reason : '') };
    }
    if (running) return { kind: 'running', label: '续跑中', color: '#d9a13c', title: 'Devin++ 已接管恢复回合，正在等待本轮完成。' };
    const terminal = items.filter((q) => q.state === 'sent' || q.state === 'failed').sort((a, b) => String(b.sentAt || b.createdAt || '').localeCompare(String(a.sentAt || a.createdAt || '')))[0] || null;
    if (!terminal) return null;
    const atMs = Date.parse(terminal.sentAt || terminal.createdAt || '');
    if (!Number.isFinite(atMs) || Date.now() - atMs > 120000) return null;
    if (terminal.state === 'failed') return { kind: 'failed', label: '续跑失败', color: '#f53b3a', title: terminal.error || '恢复回合失败' };
    return { kind: 'sent', label: '恢复回合完成', color: null, title: 'Devin++ 的恢复回合已完成；后续输出会直接出现在这个 session 里。' };
  }
  function canInterruptLocal(l) {
    if (!l) return false;
    const st = l.assessment && l.assessment.status;
    return st === 'working' || st === 'possibly_active' || st === 'idle' || st === 'at_risk' || st === 'waiting_question' || st === 'waiting_permission';
  }
  function actionBtn(label, title, onClick, danger) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dpp-btn' + (danger ? ' danger' : '');
    btn.textContent = label;
    btn.title = title || '';
    btn.onclick = (ev) => { ev.stopPropagation(); onClick(ev, btn); };
    return btn;
  }
  function renderStatusView(list) {
    const current = cur || {};
    const port = current.port || 3426;
    const localsList = Array.isArray(current.locals) ? current.locals : [];
    const cloudQ = window.__devinppCloud && window.__devinppCloud.quota;
    const pct = cloudQ && typeof cloudQ.weekly_percentage === 'number' ? cloudQ.weekly_percentage : null;
    // quota header card
    const head = paletteCard(null);
    const quotaRow = document.createElement('div');
    quotaRow.style.cssText = 'display:flex;align-items:baseline;justify-content:space-between;';
    const qt = el('span', 'dpp-title', '组织周额度');
    const qv = el('span', '', pct != null ? pct + '%' : '未知');
    qv.style.cssText = 'font-size:15px;font-weight:650;font-variant-numeric:tabular-nums;color:' + (pct != null && pct >= 80 ? 'var(--dpp-red)' : pct != null && pct >= 60 ? 'var(--dpp-amber)' : 'var(--dpp-fg)') + ';';
    quotaRow.appendChild(qt);
    quotaRow.appendChild(qv);
    head.appendChild(quotaRow);
    if (pct != null) {
      const bar = el('div', 'dpp-quota-bar');
      const fill = el('div', 'dpp-quota-fill');
      fill.style.width = Math.min(100, pct) + '%';
      if (pct >= 80) fill.style.background = 'var(--dpp-red)';
      else if (pct >= 60) fill.style.background = 'var(--dpp-amber)';
      bar.appendChild(fill);
      head.appendChild(bar);
    }
    const burn = quotaBurnInfo();
    if (burn && burn.label) head.appendChild(paletteNote('24h' + burn.label + ' · ' + burn.title.split('\\n')[0]));
    if (cloudBurnSnapshotNote()) head.appendChild(paletteNote(cloudBurnSnapshotNote()));
    list.appendChild(head);
    function cloudBurnSnapshotNote() {
      try { return burnSnapshotAge(); } catch (e) { return ''; }
    }
    // ped / fleet summary
    // marker parity with legacy panel: state && state.ped summary bits
    const ped = current.ped || {};
    const pedBits = [];
    if (Array.isArray(ped.doomLoopSessions) && ped.doomLoopSessions.length) pedBits.push('死循环 ' + ped.doomLoopSessions.length);
    if (ped.cacheWarmthSec != null) pedBits.push('缓存保温 ' + Math.round(Number(ped.cacheWarmthSec) / 60) + 'm');
    if (ped.fleetRunning != null) pedBits.push('舰队 ' + ped.fleetRunning);
    if (ped.activeGateCount != null) pedBits.push('门禁 ' + ped.activeGateCount);
    const rh = current.runtimeHealth || {};
    const devinApp = rh.devinApp || {};
    const alerts = [];
    if (devinApp.ramWarning === true || devinApp.status === 'ram_warning') alerts.push('⚠ RAM 看门狗警告：Devin Desktop 内存偏高');
    if (Array.isArray(ped.doomLoopSessions) && ped.doomLoopSessions.length) alerts.push('⚠ 死循环熔断激活：' + ped.doomLoopSessions.length + ' 个 session');
    if (alerts.length) {
      const alertBox = el('div', 'dpp-alert', alerts.join('\\n'));
      alertBox.style.whiteSpace = 'pre-wrap';
      list.appendChild(alertBox);
    }
    if (pedBits.length) list.appendChild(paletteNote('护航 · ' + pedBits.join(' · ')));
    // active sessions with controls
    const attentionStatuses = ['working', 'possibly_active', 'waiting_question', 'waiting_permission', 'needs_rescue'];
    const interesting = localsList.filter((l) => {
      const st = l && l.assessment && l.assessment.status;
      return attentionStatuses.indexOf(st) >= 0 || (l && l.liveHook && l.liveHook.doomLoop && l.liveHook.doomLoop.active);
    }).slice(0, 6);
    if (!interesting.length) {
      list.appendChild(paletteNote('当前没有活跃或待处理的本地 session。'));
    }
    for (const l of interesting) {
      const card = paletteCard(null);
      const titleRow = document.createElement('div');
      titleRow.style.cssText = 'display:flex;align-items:center;gap:7px;min-width:0;';
      const assessment = l.assessment || {};
      window.__devinppArm = window.__devinppArm || {};
      const takeoverKey = 'takeover:' + l.id;
      const armedNow = () => (window.__devinppArm[takeoverKey] || 0) > Date.now() - 8000;
      const canTake = canInterruptLocal(l) && l.lockOwner === 'external' || assessment.status === 'needs_rescue';
      const stColor = assessment.status === 'needs_rescue' ? 'var(--dpp-red)' : assessment.status === 'working' ? 'var(--dpp-green)' : 'var(--dpp-amber)';
      const dotEl = el('span', '');
      dotEl.style.cssText = 'width:7px;height:7px;border-radius:50%;background:' + stColor + ';flex-shrink:0;';
      const titleEl = el('span', 'dpp-title', '');
      titleEl.textContent = short(l.title || l.id, 34);
      titleEl.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      titleRow.appendChild(dotEl);
      titleRow.appendChild(titleEl);
      card.appendChild(titleRow);
      const repoText = l.repoName ? String(l.repoName) + (l.gitBranch ? '@' + String(l.gitBranch) : '') : '';
      const ctxPct = l.contextWindow && l.tokens ? Math.min(999, Math.round((l.tokens / l.contextWindow) * 100)) : null;
      const detailBits = [assessment.label || assessment.status || ''];
      if (repoText) detailBits.push(repoText);
      if (ctxPct != null) detailBits.push('ctx ' + ctxPct + '%');
      if (l.liveHook && l.liveHook.toolName) detailBits.push(l.liveHook.toolName);
      card.appendChild(paletteNote(detailBits.filter(Boolean).join(' · ')));
      const rescue = rescueInfoFor(l.id);
      if (rescue) {
        const rn = paletteNote(rescue.label);
        rn.style.color = rescue.color || 'var(--dpp-fg-2)';
        rn.title = rescue.title;
        card.appendChild(rn);
      }
      const btnRow = document.createElement('div');
      btnRow.style.cssText = 'display:flex;gap:5px;flex-wrap:wrap;margin-top:5px;';
      btnRow.appendChild(actionBtn('排队下轮', '当前回合结束后自动续跑下一条 prompt（/api/chain/add FIFO）', () => {
        const text = String(prompt('输入要在当前回合结束后自动续跑的 prompt：') || '').trim();
        if (!text) return;
        postPaletteCommand('/api/chain/add', { sessionId: l.id, prompt: text }, '排队下轮');
      }));
      if (canTake) {
        const takeBtn = actionBtn(armedNow() ? '确认中断' : '接管', armedNow() ? '再次点击会强制关闭当前 ACP/Desktop 句柄；若 session 正在生成，当前回合会被取消。确认后开始 watch。' : '检测到外部句柄占用。强制接管可能取消正在生成的回合；第一次点击仅进入确认状态。', (ev, btn) => {
          if (!armedNow()) {
            window.__devinppArm[takeoverKey] = Date.now();
            btn.textContent = '确认中断';
            btn.classList.add('danger');
            return;
          }
          delete window.__devinppArm[takeoverKey];
          btn.textContent = '接管中';
          daemonFetch('http://127.0.0.1:' + port + '/api/watch?force=1&session=' + encodeURIComponent(l.id), localWriteInit())
            .then(() => { btn.textContent = '已接管'; })
            .catch(() => { btn.textContent = '失败'; });
        }, armedNow());
        btnRow.appendChild(takeBtn);
      } else if (!l.watching) {
        btnRow.appendChild(actionBtn('观察', '让 Devin++ watch 这个 session，记录用量并在上下文危险时自动压缩', () => {
          if (!confirm('让 Devin++ watch ' + l.id + '？这会接管本地 ACP 观察，不会发送新 prompt。')) return;
          daemonFetch('http://127.0.0.1:' + port + '/api/watch?session=' + encodeURIComponent(l.id), localWriteInit())
            .then(() => commandFeedback('已开始观察', '#00ec7e'))
            .catch(() => commandFeedback('观察失败', '#f53b3a'));
        }));
      }
      if (rescue && rescue.kind === 'pending') {
        const cancelKey = 'cancel:' + l.id;
        const armedCancel = () => (window.__devinppArm[cancelKey] || 0) > Date.now() - 8000;
        const cancelBtn = actionBtn(armedCancel() ? '确认取消' : '取消续跑', '取消这个 session 尚未发送的自动续跑。已发送给模型的 prompt 无法撤回；第一次点击仅确认。', (ev, btn) => {
          if (!armedCancel()) {
            window.__devinppArm[cancelKey] = Date.now();
            btn.textContent = '确认取消';
            btn.classList.add('danger');
            return;
          }
          delete window.__devinppArm[cancelKey];
          btn.textContent = '取消中';
          daemonFetch('http://127.0.0.1:' + port + '/api/queue/cancel', localWriteInit({ sessionId: l.id }))
            .then(async (r) => {
              const body = await r.json().catch(() => ({}));
              btn.textContent = r.ok && body.cancelled ? '已取消' : '失败';
            })
            .catch(() => { btn.textContent = '失败'; });
        }, armedCancel());
        btnRow.appendChild(cancelBtn);
      }
      card.appendChild(btnRow);
      list.appendChild(card);
    }
    // quick actions
    const topLocal = interesting[0] || localsList[0] || null;
    const workspace = topLocal ? String(topLocal.working_directory || topLocal.cwd || '') : '';
    const quickCard = paletteCard('快捷操作');
    const qRow = document.createElement('div');
    qRow.style.cssText = 'display:flex;gap:5px;flex-wrap:wrap;';
    qRow.appendChild(actionBtn('独立复审', 'Trigger Independent Diff Review · /api/review', () => {
      if (!workspace) { commandFeedback('没有可用本地 workspace，无法触发 review', '#f53b3a'); return; }
      postPaletteCommand('/api/review', { cwd: workspace, kind: 'review', sourceSessionId: topLocal && topLocal.id || null }, 'Independent Diff Review');
    }));
    qRow.appendChild(actionBtn('交接快照', 'Trigger Fresh Handoff Brief · /api/session/handoff', () => {
      if (!topLocal || !topLocal.id) { commandFeedback('没有可用本地 session，无法触发 handoff', '#f53b3a'); return; }
      postPaletteCommand('/api/session/handoff', { sessionId: topLocal.id }, 'Fresh Handoff Brief');
    }));
    qRow.appendChild(actionBtn('Open Desktop Diagnostics (#25 / #34)', 'process RAM watchdog, skills health, logs, credential audit · ?tab=boost&sub=diagnostics', () => {
      window.open('http://127.0.0.1:' + port + '/?tab=boost&sub=diagnostics', '_blank');
      closeCommandPalette();
    }));
    qRow.appendChild(actionBtn('打开完整窗口', '打开原生 macOS 窗口（devinpp://open 由菜单栏应用接管）；未安装时回退浏览器', () => {
      // devinpp://open raises the native NSWindow via the menu bar app; browser fallback fires only if nothing handles it
      try { window.open('devinpp://open', '_blank'); } catch (e) {}
      closeCommandPalette();
    }));
    quickCard.appendChild(qRow);
    list.appendChild(quickCard);
    // Queue Next Prompt for Active Session (#62) — kept as a discoverable full-row action
    if (topLocal && topLocal.id) {
      list.appendChild(paletteRow('Queue Next Prompt for Active Session (#62)', 'FIFO chain: ' + (topLocal.title || topLocal.id), () => {
        const text = String(prompt('输入要在当前回合结束后自动续跑的 prompt：') || '').trim();
        if (!text) return;
        postPaletteCommand('/api/chain/add', { sessionId: topLocal.id, prompt: text }, 'Queue Next Prompt');
      }, '#00ec7e'));
    }
    // 24h usage rows
    const usageRowsHere = getUsageRows();
    if (usageRowsHere.length) {
      const usageCard = paletteCard('24h 本地模型用量（观测非账单）');
      for (const row of usageRowsHere.slice(0, 4)) {
        const total = Number(row.input || 0) + Number(row.cache || 0);
        const official = row.free === true ? '免费' : row.free === false ? '付费' : '?';
        const lineEl = document.createElement('div');
        lineEl.className = 'dpp-row';
        const l1 = el('span', '', short(row.label || row.model, 22));
        l1.style.cssText = 'flex:1;font-size:11px;color:var(--dpp-fg-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        const l2 = el('span', '', official + ' · in+cache ' + fmtStatusNum(total));
        l2.style.cssText = 'font-size:10.5px;color:var(--dpp-fg-muted);font-variant-numeric:tabular-nums;';
        lineEl.appendChild(l1);
        lineEl.appendChild(l2);
        usageCard.appendChild(lineEl);
      }
      usageCard.title = usageChipTitle();
      list.appendChild(usageCard);
    }
  }

  function renderCliBridgeTab(list, filter) {
    const t = dppTheme();
    const apply = (snap) => {
      if (!commandPaletteOpen() || window.__devinppPaletteTab !== 'cli') return;
      list.textContent = '';
      const matches = (parts) => !filter || parts.join(' ').toLowerCase().indexOf(filter) >= 0;
      if (matches(['版本', 'binary', 'version'])) {
        const card = paletteCard('CLI 版本检测');
        for (const b of snap.binaries.binaries) {
          const row = document.createElement('div');
          row.style.cssText = 'display:flex;align-items:center;gap:7px;font-size:11px;color:' + t.dim + ';';
          const active = b.path === snap.binaries.preferredBinary;
          const dot = document.createElement('span');
          dot.style.cssText = 'width:6px;height:6px;border-radius:50%;background:' + (active ? '#00ec7e' : t.faint) + ';flex-shrink:0;';
          const tx = document.createElement('span');
          tx.textContent = (b.version || '?') + ' · ' + b.source + ' · ' + b.path;
          tx.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' + (active ? 'color:' + t.fg + ';font-weight:600;' : '');
          row.appendChild(dot); row.appendChild(tx);
          card.appendChild(row);
        }
        if (snap.binaries.hasVersionSkew) {
          const warn = paletteNote('⚠ 检测到版本不一致：' + (snap.binaries.skewSummary || '') + '\\n建议升级落后的一侧，避免行为差异。');
          warn.style.color = '#d9a13c';
          card.appendChild(warn);
        }
        list.appendChild(card);
      }
      if (matches(['压缩', '阈值', '审批', 'approval', 'compaction', 'config', '配置'])) {
        const card = paletteCard('上下文与审批调优');
        const cfg = snap.config || {};
        card.appendChild(paletteNote('自动压缩阈值 · 当前: ' + (cfg.compactionThresholdTokens ? (cfg.compactionThresholdTokens / 1000) + 'k' : '默认')));
        const chips = document.createElement('div');
        chips.style.cssText = 'display:flex;gap:5px;flex-wrap:wrap;';
        for (const k of [120, 160, 180, 220]) {
          chips.appendChild(paletteMiniBtn(k + 'k', () => palettePost('/api/cli-bridge/config', { compactionThresholdTokens: k * 1000 }, '压缩阈值 ' + k + 'k', 'cli'), { primary: cfg.compactionThresholdTokens === k * 1000 }));
        }
        card.appendChild(chips);
        card.appendChild(paletteNote('工具审批模式 · 当前: ' + (cfg.approvalMode || '默认')));
        const modes = document.createElement('div');
        modes.style.cssText = 'display:flex;gap:5px;flex-wrap:wrap;';
        for (const mode of ['normal', 'accept-edits', 'smart', 'bypass']) {
          modes.appendChild(paletteMiniBtn(mode, () => palettePost('/api/cli-bridge/config', { approvalMode: mode }, '审批模式 ' + mode, 'cli'), { primary: cfg.approvalMode === mode }));
        }
        card.appendChild(modes);
        list.appendChild(card);
      }
      if (matches(['daemon', '沙箱', 'sandbox', '后台'])) {
        const card = paletteCard('devin daemon 与沙箱');
        const d = snap.daemon || {};
        const s = snap.sandbox || {};
        card.appendChild(paletteNote('daemon: ' + (d.running === true ? '运行中' + (d.pid ? ' · pid ' + d.pid : '') + (d.sessionsLoaded != null ? ' · ' + d.sessionsLoaded + ' sessions' : '') : d.running === false ? '未运行' : '状态未知') + '\\nSeatbelt 沙箱: ' + (s.supported === true ? '就绪' : s.supported === false ? '不可用' : '未知')));
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:5px;';
        row.appendChild(paletteMiniBtn('启动 Daemon', () => palettePost('/api/cli-bridge/daemon', { action: 'start' }, '启动 daemon', 'cli'), { primary: true }));
        row.appendChild(paletteMiniBtn('停止 Daemon', () => palettePost('/api/cli-bridge/daemon', { action: 'stop' }, '停止 daemon', 'cli')));
        card.appendChild(row);
        list.appendChild(card);
      }
      if (matches(['mcp', '服务器'])) {
        const card = paletteCard('MCP 服务器');
        if (!snap.mcp.servers.length) card.appendChild(paletteNote('未配置 MCP 服务器'));
        for (const server of snap.mcp.servers) {
          const row = document.createElement('div');
          row.style.cssText = 'display:flex;align-items:center;gap:7px;font-size:11px;';
          const tx = document.createElement('span');
          tx.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:' + t.fg + ';';
          tx.textContent = server.name + (server.transport ? ' · ' + server.transport : '');
          row.appendChild(tx);
          const isOn = server.enabled !== false;
          row.appendChild(paletteMiniBtn(isOn ? '禁用' : '启用', () => palettePost('/api/cli-bridge/mcp/toggle', { name: server.name, enabled: !isOn }, (isOn ? '禁用 ' : '启用 ') + server.name, 'cli'), { primary: !isOn }));
          card.appendChild(row);
        }
        list.appendChild(card);
      }
      if (matches(['插件', 'plugins', '运维'])) {
        const card = paletteCard('插件运维 · ' + snap.plugins.items.length + ' 个已安装');
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:5px;';
        row.appendChild(paletteMiniBtn('更新全部插件', () => palettePost('/api/cli-bridge/plugins', { action: 'update' }, '更新插件', 'cli'), { primary: true }));
        row.appendChild(paletteMiniBtn('清理废弃插件', () => palettePost('/api/cli-bridge/plugins', { action: 'prune' }, '清理插件', 'cli')));
        card.appendChild(row);
        if (snap.plugins.items.length) {
          card.appendChild(paletteNote(snap.plugins.items.slice(0, 5).map((p) => p.id + (p.version ? '@' + p.version : '')).join(' · ')));
        }
        list.appendChild(card);
      }
      if (!list.children.length) {
        const empty = paletteNote(filter ? '没有匹配的 CLI 增强项' : 'CLI 数据加载中…');
        empty.style.padding = '16px';
        list.appendChild(empty);
      }
    };
    list.textContent = '';
    const loading = paletteNote('正在读取 CLI 桥接数据…');
    loading.style.padding = '16px';
    list.appendChild(loading);
    paletteFetch('cli', '/api/cli-bridge', apply);
  }
  function renderTasksTab(list, filter) {
    const t = dppTheme();
    const statusMeta = { todo: ['待办', '#8a8f98'], in_progress: ['进行中', '#00ec7e'], review: ['待验收', '#d9a13c'], done: ['已完成', '#8a8f98'] };
    const apply = (data) => {
      if (!commandPaletteOpen() || window.__devinppPaletteTab !== 'tasks') return;
      list.textContent = '';
      const quick = document.createElement('div');
      quick.style.cssText = 'display:flex;gap:5px;padding:1px 2px 6px;';
      const titleInput = document.createElement('input');
      titleInput.type = 'text';
      titleInput.placeholder = '+ 新建任务标题，回车创建…';
      titleInput.style.cssText = 'flex:1;min-width:0;height:26px;padding:0 9px;border:1px solid ' + t.inputBorder + ';border-radius:8px;outline:none;background:' + t.inputBg + ';color:' + t.fg + ';font:12px/1 Inter,-apple-system,system-ui,sans-serif;';
      titleInput.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' && titleInput.value.trim()) {
          palettePost('/api/tasks', { title: titleInput.value.trim() }, '新建任务', 'tasks');
          titleInput.value = '';
        }
        ev.stopPropagation();
      });
      quick.appendChild(titleInput);
      list.appendChild(quick);
      const tasks = (data.tasks || []).filter((task) => task.status !== 'done').filter((task) => !filter || (task.id + ' ' + task.title + ' ' + task.body).toLowerCase().indexOf(filter) >= 0);
      if (!tasks.length) {
        const empty = paletteNote((data.tasks || []).length ? '没有进行中的任务 · 全部已完成' : '还没有任务 · 输入标题回车创建第一条');
        empty.style.padding = '12px 16px';
        list.appendChild(empty);
        return;
      }
      for (const task of tasks.slice(0, 10)) {
        const card = document.createElement('div');
        card.style.cssText = 'border:1px solid ' + t.border + ';border-radius:10px;padding:8px 10px;display:flex;flex-direction:column;gap:5px;';
        const top = document.createElement('div');
        top.style.cssText = 'display:flex;align-items:center;gap:7px;';
        const idBadge = document.createElement('span');
        idBadge.style.cssText = 'font-size:10px;padding:2px 6px;border-radius:99px;background:' + t.inputBg + ';color:' + t.dim + ';font-weight:600;flex-shrink:0;';
        idBadge.textContent = task.id;
        const meta = statusMeta[task.status] || statusMeta.todo;
        const statusPill = document.createElement('span');
        statusPill.style.cssText = 'font-size:10px;padding:2px 6px;border-radius:99px;color:' + meta[1] + ';border:1px solid ' + meta[1] + '33;flex-shrink:0;';
        statusPill.textContent = meta[0];
        const title = document.createElement('span');
        title.style.cssText = 'flex:1;min-width:0;font-size:12px;font-weight:600;color:' + t.fg + ';overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        title.textContent = task.title;
        top.appendChild(idBadge); top.appendChild(statusPill); top.appendChild(title);
        card.appendChild(top);
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:5px;';
        row.appendChild(paletteMiniBtn('填入输入框', () => insertIntoComposer('[' + task.id + '] ' + task.title + (task.body ? '\\n\\n' + task.body : ''))));
        if (!task.sessionId) {
          row.appendChild(paletteMiniBtn('交新会话启动', () => palettePost('/api/tasks/start', { id: task.id }, task.id + ' 启动', 'tasks'), { primary: true }));
        } else {
          const linked = paletteNote('已关联会话 ' + String(task.sessionId).slice(0, 12) + '…');
          linked.style.cssText += ';align-self:center;font-size:10px;';
          row.appendChild(linked);
        }
        card.appendChild(row);
        list.appendChild(card);
      }
    };
    list.textContent = '';
    const loading = paletteNote('正在读取任务看板…');
    loading.style.padding = '16px';
    list.appendChild(loading);
    paletteFetch('tasks', '/api/tasks', apply);
  }
  // ---- prompts studio view ---------------------------------------------------
  function renderPromptsStudio(list, filter) {
    const apply = (data) => {
      if (!commandPaletteOpen() || window.__devinppPaletteTab !== 'prompts') return;
      if (window.__devinppPromptEditing) return;
      list.textContent = '';
      const presets = (data && data.presets) || [];
      const q = String(filter || '').toLowerCase();
      const matched = presets.filter((p) => !q || (p.slug + ' ' + p.title + ' ' + (p.description || '')).toLowerCase().indexOf(q) >= 0);
      // top control row: create button
      const ctrlRow = document.createElement('div');
      ctrlRow.style.cssText = 'display:flex;justify-content:flex-end;margin-bottom:8px;';
      ctrlRow.appendChild(actionBtn('管理模板 ↗', '模板编辑统一在 Devin++ 主窗口进行', () => {
        try { window.open('devinpp://open?tab=prompts', '_self'); } catch (e) {}
      }));
      list.appendChild(ctrlRow);
      if (!matched.length) {
        list.appendChild(paletteNote('没有匹配的模板。输入 /pp:<slug> 加参数后按 ⌘⇧Enter 也可以直接在输入框展开。'));
      }
      for (const p of matched) {
        const card = paletteCard(null);
        const headRow = document.createElement('div');
        headRow.style.cssText = 'display:flex;align-items:center;gap:7px;cursor:pointer;';
        headRow.setAttribute('data-nav', '1');
        const slug = el('span', 'dpp-slug', '/pp:' + p.slug);
        const titleEl = el('span', 'dpp-title', '');
        titleEl.textContent = p.title;
        titleEl.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        headRow.appendChild(slug);
        headRow.appendChild(titleEl);
        if (p.customized) {
          const cust = el('span', 'dpp-slug', '已自定义');
          cust.style.color = 'var(--dpp-amber)';
          headRow.appendChild(cust);
        }
        const expander = el('span', 'dpp-muted', '▸');
        headRow.appendChild(expander);
        card.appendChild(headRow);
        const detail = document.createElement('div');
        detail.style.display = 'none';
        detail.appendChild(paletteNote(p.description || ''));
        const argInput = document.createElement('input');
        argInput.type = 'text';
        argInput.placeholder = '补充上下文 / 参数（可留空直接填入）';
        argInput.style.marginTop = '5px';
        detail.appendChild(argInput);
        const btnRow = document.createElement('div');
        btnRow.style.cssText = 'display:flex;gap:5px;flex-wrap:wrap;margin-top:7px;';
        const fillBtn = actionBtn('填入输入框', '展开模板并安全填入 Devin 输入框（Slate 事务，可 ⌘Z 撤销）', () => {
          expandPresetAndInsert(p.slug, argInput.value || '');
        });
        fillBtn.classList.add('primary');
        btnRow.appendChild(fillBtn);
        btnRow.appendChild(actionBtn('复制', '展开后复制到剪贴板', () => {
          daemonFetch('http://127.0.0.1:' + commandPort() + '/api/prompts/expand', localWriteInit({ preset: p.slug, args: argInput.value || '' }))
            .then(async (r) => {
              const body = await r.json().catch(() => ({}));
              if (!r.ok || !body.ok) throw new Error(body.error || 'expand failed');
              try { await navigator.clipboard.writeText(body.text); } catch (e) {}
              commandFeedback('已复制展开结果', '#00ec7e');
            })
            .catch((e) => { noteCommandFailed('/api/prompts/expand', e); commandFeedback('复制失败: ' + String(e && e.message || e).slice(0, 120), '#f53b3a'); });
        }));
        btnRow.appendChild(actionBtn('编辑', '编辑此模板（内置模板将保存为自定义覆盖）', () => renderPromptEditor(list, p)));
        if (p.builtin && p.customized) {
          btnRow.appendChild(actionBtn('恢复默认', '恢复为内置默认模板（删除自定义覆盖）', () => {
            palettePost('/api/prompts/reset', { slug: p.slug }, '恢复默认 /pp:' + p.slug, 'prompts');
          }));
        }
        if (!p.builtin) {
          btnRow.appendChild(actionBtn('删除', '删除此自定义模板', () => {
            if (!confirm('删除模板 /pp:' + p.slug + '？')) return;
            palettePost('/api/prompts/delete', { id: p.id }, '删除模板', 'prompts');
          }, true));
        }
        detail.appendChild(btnRow);
        card.appendChild(detail);
        let open = false;
        headRow.onclick = () => {
          open = !open;
          detail.style.display = open ? 'block' : 'none';
          expander.textContent = open ? '▾' : '▸';
          if (open) setTimeout(() => { try { argInput.focus(); } catch (e) {} }, 0);
        };
        list.appendChild(card);
      }
    };
    paletteFetch('prompts', '/api/prompts', apply);
  }
  function renderPromptEditor(list, preset) {
    window.__devinppPromptEditing = true;
    list.textContent = '';
    const card = paletteCard(preset ? '编辑模板 /pp:' + preset.slug : '新建提示词模板');
    const nameLabel = el('span', 'dpp-label', '名称');
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.value = preset ? preset.title : '';
    nameInput.placeholder = '例如：深度复盘';
    const slugLabel = el('span', 'dpp-label', '英文短名 slug（小写字母/数字/连字符）');
    const slugInput = document.createElement('input');
    slugInput.type = 'text';
    slugInput.value = preset ? preset.slug : '';
    slugInput.placeholder = '例如：deep-review';
    slugInput.disabled = !!(preset && preset.builtin);
    const descLabel = el('span', 'dpp-label', '一句话说明');
    const descInput = document.createElement('input');
    descInput.type = 'text';
    descInput.value = preset ? (preset.description || '') : '';
    const bodyLabel = el('span', 'dpp-label', '模板内容（支持 $ARGUMENTS、$1..$9、$NAME 命名参数）');
    const bodyInput = document.createElement('textarea');
    bodyInput.rows = 7;
    bodyInput.value = preset ? preset.body : '';
    if (preset && preset.builtin && preset.originalBody) {
      const orig = paletteNote('内置默认原文：\\n' + preset.originalBody);
      orig.style.cssText += ';max-height:120px;overflow-y:auto;border:1px dashed var(--dpp-border);border-radius:7px;padding:6px;';
      card.appendChild(orig);
    }
    for (const pair of [[nameLabel, nameInput], [slugLabel, slugInput], [descLabel, descInput], [bodyLabel, bodyInput]]) {
      card.appendChild(pair[0]);
      card.appendChild(pair[1]);
    }
    const btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;gap:6px;margin-top:8px;';
    const saveBtn = actionBtn('保存模板', '', () => {
      const slug = slugInput.value.trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(slug)) { commandFeedback('slug 只能是小写字母/数字/连字符', '#f53b3a'); return; }
      if (!nameInput.value.trim() || !bodyInput.value.trim()) { commandFeedback('名称和内容不能为空', '#f53b3a'); return; }
      palettePost('/api/prompts', {
        ...(preset && preset.id && !preset.builtin ? { id: preset.id } : {}),
        slug,
        title: nameInput.value.trim(),
        description: descInput.value.trim(),
        body: bodyInput.value,
      }, '保存模板', 'prompts');
      window.__devinppPromptEditing = false;
      setTimeout(() => { if (commandPaletteOpen()) renderCommandPalette(); }, 350);
    });
    saveBtn.classList.add('primary');
    btnRow.appendChild(saveBtn);
    btnRow.appendChild(actionBtn('取消', '', () => {
      window.__devinppPromptEditing = false;
      renderCommandPalette();
    }));
    card.appendChild(btnRow);
    list.appendChild(card);
    setTimeout(() => { try { nameInput.focus(); } catch (e) {} }, 0);
  }
  // ---- enhance view: cli-exclusive capabilities ------------------------------
  function renderEnhanceView(list) {
    const subtabs = [['sandbox', '沙箱新会话'], ['config', '配置与 MCP'], ['forward', '云端转发'], ['tasks', '任务 T-N']];
    if (!window.__devinppEnhanceSub) window.__devinppEnhanceSub = 'sandbox';
    const bar = document.createElement('div');
    bar.style.cssText = 'display:flex;gap:5px;margin-bottom:9px;flex-wrap:wrap;';
    for (const def of subtabs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dpp-subtab' + (window.__devinppEnhanceSub === def[0] ? ' on' : '');
      btn.textContent = def[1];
      btn.onclick = (ev) => {
        ev.stopPropagation();
        window.__devinppEnhanceSub = def[0];
        renderCommandPalette();
      };
      bar.appendChild(btn);
    }
    list.appendChild(bar);
    const host = document.createElement('div');
    list.appendChild(host);
    if (window.__devinppEnhanceSub === 'config') {
      renderCliBridgeTab(host, '');
    } else if (window.__devinppEnhanceSub === 'tasks') {
      renderTasksTab(host, '');
    } else if (window.__devinppEnhanceSub === 'forward') {
      renderForwardSub(host);
    } else {
      renderSandboxSub(host);
    }
  }
  function renderSandboxSub(host) {
    const card = paletteCard('沙箱隔离新会话');
    card.appendChild(paletteNote('通过 devin CLI 启动独立后台会话：macOS Seatbelt 沙箱 + 自选权限模式。Desktop 界面做不到这一层隔离。'));
    const promptLabel = el('span', 'dpp-label', '任务 prompt');
    const promptInput = document.createElement('textarea');
    promptInput.rows = 4;
    promptInput.placeholder = '例如：审计 src/ 目录的外部输入校验，只报告真实可利用问题';
    const cwdLabel = el('span', 'dpp-label', '工作目录（可留空）');
    const cwdInput = document.createElement('input');
    cwdInput.type = 'text';
    cwdInput.placeholder = '/Users/you/project';
    const modelLabel = el('span', 'dpp-label', '模型（可留空用默认）');
    const modelInput = document.createElement('input');
    modelInput.type = 'text';
    modelInput.placeholder = 'swe-2.1-medium';
    card.appendChild(promptLabel);
    card.appendChild(promptInput);
    card.appendChild(cwdLabel);
    card.appendChild(cwdInput);
    card.appendChild(modelLabel);
    card.appendChild(modelInput);
    const modeLabel = el('span', 'dpp-label', '权限模式');
    card.appendChild(modeLabel);
    let mode = 'smart';
    const modeRow = document.createElement('div');
    modeRow.style.cssText = 'display:flex;gap:5px;flex-wrap:wrap;margin-bottom:6px;';
    const modeBtns = [];
    for (const m of ['smart', 'accept-edits', 'normal', 'dangerous']) {
      const b = paletteMiniBtn(m, () => {
        mode = m;
        for (const x of modeBtns) x.classList.toggle('on', x === b);
      }, { primary: m === mode });
      if (m === mode) b.classList.add('on');
      modeBtns.push(b);
      modeRow.appendChild(b);
    }
    card.appendChild(modeRow);
    let sandboxOn = true;
    const sandRow = document.createElement('div');
    sandRow.style.cssText = 'display:flex;align-items:center;gap:7px;margin-bottom:7px;';
    const sandToggle = paletteMiniBtn('Seatbelt 沙箱 · 开', () => {
      sandboxOn = !sandboxOn;
      sandToggle.textContent = sandboxOn ? 'Seatbelt 沙箱 · 开' : 'Seatbelt 沙箱 · 关';
      sandToggle.classList.toggle('on', sandboxOn);
    }, { primary: true });
    sandToggle.classList.add('on');
    sandRow.appendChild(sandToggle);
    card.appendChild(sandRow);
    const launchBtn = actionBtn('启动沙箱会话', 'POST /api/cli-bridge/launch-session — 后台独立运行，不占用当前窗口', () => {
      const promptText = promptInput.value.trim();
      if (!promptText) { commandFeedback('prompt 不能为空', '#f53b3a'); return; }
      palettePost('/api/cli-bridge/launch-session', {
        prompt: promptText,
        ...(cwdInput.value.trim() ? { cwd: cwdInput.value.trim() } : {}),
        ...(modelInput.value.trim() ? { model: modelInput.value.trim() } : {}),
        permissionMode: mode,
        sandbox: sandboxOn,
      }, '沙箱会话启动', null);
    });
    launchBtn.classList.add('primary');
    card.appendChild(launchBtn);
    host.appendChild(card);
  }
  function renderForwardSub(host) {
    const apply = (snap) => {
      if (!commandPaletteOpen() || window.__devinppPaletteTab !== 'enhance' || window.__devinppEnhanceSub !== 'forward') return;
      host.textContent = '';
      const fwd = (snap && snap.forwards) || [];
      const card = paletteCard('云端盒子端口转发 (devin forward)');
      if (!fwd.length) card.appendChild(paletteNote('当前没有活跃转发。'));
      for (const f of fwd) {
        const rowEl = document.createElement('div');
        rowEl.className = 'dpp-row';
        const link = document.createElement('span');
        link.textContent = 'http://127.0.0.1:' + f.localPort + ' → :' + f.remotePort + ' · ' + (f.status || '');
        link.style.cssText = 'flex:1;font-size:11px;color:var(--dpp-blue);cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        link.onclick = () => window.open(f.url, '_blank');
        rowEl.appendChild(link);
        if (f.status === 'running') {
          rowEl.appendChild(actionBtn('停止', '', () => palettePost('/api/cli-bridge/forward/stop', { id: f.id }, '停止转发', 'cli')));
        }
        card.appendChild(rowEl);
      }
      const form = document.createElement('div');
      form.style.cssText = 'display:flex;flex-direction:column;gap:5px;margin-top:7px;border-top:1px solid var(--dpp-border);padding-top:7px;';
      const sessInput = document.createElement('input');
      sessInput.type = 'text';
      sessInput.placeholder = '云端 Session ID';
      const portRow = document.createElement('div');
      portRow.style.cssText = 'display:flex;gap:5px;';
      const lp = document.createElement('input');
      lp.type = 'text';
      lp.placeholder = '本地端口';
      const rp = document.createElement('input');
      rp.type = 'text';
      rp.placeholder = '远端端口';
      portRow.appendChild(lp);
      portRow.appendChild(rp);
      const startBtn = actionBtn('启动转发', '', () => {
        palettePost('/api/cli-bridge/forward/start', {
          session: sessInput.value.trim(),
          localPort: Number(lp.value),
          remotePort: Number(rp.value),
        }, '启动转发', 'cli');
      });
      startBtn.classList.add('primary');
      form.appendChild(sessInput);
      form.appendChild(portRow);
      form.appendChild(startBtn);
      card.appendChild(form);
      host.appendChild(card);
    };
    paletteFetch('cli', '/api/cli-bridge', apply);
  }
  // ---- inline T-N task board (H2: real task board inside devin desktop) -----
  function fetchTasksIntoCache(then) {
    paletteFetch('tasks', '/api/tasks', (data) => {
      window.__devinppTasksCache = (data && data.tasks) || [];
      updateDock();
      if (typeof then === 'function') then(window.__devinppTasksCache);
    });
  }
  function taskPost(path, body, after) {
    daemonFetch('http://127.0.0.1:' + commandPort() + path, localWriteInit(body))
      .then((r) => r.json().catch(() => ({})))
      .then(() => {
        const data = paletteData();
        data.tasks = null; data.tasksAt = 0;
        fetchTasksIntoCache();
        if (typeof after === 'function') after();
      })
      .catch((e) => { noteCommandFailed(path, e); if (typeof after === 'function') after(); });
  }
  const TASK_STATUS_NEXT = { todo: 'in_progress', in_progress: 'review', review: 'done', done: 'todo' };
  const TASK_STATUS_LABEL = { todo: '待办', in_progress: '进行', review: '复审', done: '完成' };
  function taskFillPrompt(t) {
    return '[' + 'T-' + t.number + '] ' + t.title + (t.body ? '\\n\\n' + t.body : '');
  }
  function renderTasksView(list, query) {
    const q = String(query || '').toLowerCase();
    // quick-add bar
    const qa = document.createElement('div');
    qa.className = 'dpp-quickadd';
    const qaInput = document.createElement('input');
    qaInput.type = 'text';
    qaInput.placeholder = '+ 快速记录任务（Enter 创建 T-N）';
    qaInput.onkeydown = (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter' && qaInput.value.trim()) {
        const title = qaInput.value.trim().slice(0, 200);
        qaInput.value = '';
        taskPost('/api/tasks', { title }, () => renderCommandPalette());
      }
    };
    qaInput.onclick = (ev) => ev.stopPropagation();
    qa.appendChild(qaInput);
    list.appendChild(qa);
    const render = (tasks) => {
      if (!commandPaletteOpen() || (window.__devinppPaletteTab !== 'tasks' && window.__devinppPaletteTab !== 'all')) return;
      for (const node of Array.from(list.querySelectorAll('[data-tasklist]'))) node.remove();
      const host = document.createElement('div');
      host.setAttribute('data-tasklist', '1');
      const matched = (tasks || []).filter((t) => !q || (t.title + ' ' + (t.body || '') + ' t-' + t.number).toLowerCase().indexOf(q) >= 0);
      if (!matched.length) {
        const note = paletteNote(q ? '没有匹配的任务' : '还没有任务。在上面输入一行标题按 Enter，立刻变成可追踪的 T-N。');
        host.appendChild(note);
      }
      for (const t of matched) {
        const row = document.createElement('div');
        row.className = 'dpp-task-row';
        row.setAttribute('data-nav', '1');
        const tag = document.createElement('span');
        tag.className = 'dpp-task-tag';
        tag.textContent = 'T-' + t.number;
        const prio = document.createElement('span');
        prio.className = 'dpp-task-prio';
        prio.style.background = t.priority === 'high' ? 'var(--dpp-red)' : t.priority === 'low' ? 'var(--dpp-fg-muted)' : 'var(--dpp-amber)';
        const titleEl = document.createElement('span');
        titleEl.className = 'dpp-task-title';
        titleEl.textContent = t.title;
        titleEl.title = t.title;
        const statusBtn = document.createElement('button');
        statusBtn.type = 'button';
        statusBtn.className = 'dpp-task-status st-' + t.status;
        statusBtn.textContent = TASK_STATUS_LABEL[t.status] || t.status;
        statusBtn.title = '点击切换状态: todo → in_progress → review → done';
        statusBtn.onclick = (ev) => {
          ev.stopPropagation();
          taskPost('/api/tasks/update', { id: t.id, status: TASK_STATUS_NEXT[t.status] || 'todo' }, () => renderCommandPalette());
        };
        const fillBtn = document.createElement('button');
        fillBtn.type = 'button';
        fillBtn.className = 'dpp-chip';
        fillBtn.textContent = '填入';
        fillBtn.title = '把任务 prompt 安全填入 Devin 输入框，并标记为进行中';
        fillBtn.onclick = (ev) => {
          ev.stopPropagation();
          insertIntoComposer(taskFillPrompt(t));
          if (t.status === 'todo') taskPost('/api/tasks/update', { id: t.id, status: 'in_progress' });
          closeCommandPalette();
        };
        const launchBtn = document.createElement('button');
        launchBtn.type = 'button';
        launchBtn.className = 'dpp-chip';
        launchBtn.textContent = '新会话';
        launchBtn.title = '以此任务直接开跑一个全新的本地会话';
        launchBtn.onclick = (ev) => {
          ev.stopPropagation();
          launchBtn.textContent = '…';
          taskPost('/api/tasks/start', { id: t.id }, () => {
            launchBtn.textContent = '新会话';
            closeCommandPalette();
          });
        };
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'dpp-chip';
        delBtn.textContent = '×';
        delBtn.title = '删除任务';
        delBtn.onclick = (ev) => {
          ev.stopPropagation();
          taskPost('/api/tasks/delete', { id: t.id }, () => renderCommandPalette());
        };
        row.appendChild(tag);
        row.appendChild(prio);
        row.appendChild(titleEl);
        row.appendChild(statusBtn);
        row.appendChild(fillBtn);
        row.appendChild(launchBtn);
        row.appendChild(delBtn);
        row.onclick = (ev) => {
          ev.stopPropagation();
          insertIntoComposer(taskFillPrompt(t));
          if (t.status === 'todo') taskPost('/api/tasks/update', { id: t.id, status: 'in_progress' });
          closeCommandPalette();
        };
        host.appendChild(row);
      }
      list.appendChild(host);
      refreshPalSelection();
    };
    if (Array.isArray(window.__devinppTasksCache)) {
      render(window.__devinppTasksCache);
    }
    fetchTasksIntoCache((tasks) => render(tasks));
  }
  // compact prompts quick-rows shared by the 全部 tab (studio stays on 模板 tab)
  function renderPromptsQuick(list, query) {
    const apply = (data) => {
      if (!commandPaletteOpen() || window.__devinppPaletteTab !== 'all') return;
      for (const node of Array.from(list.querySelectorAll('[data-pquick]'))) node.remove();
      const host = document.createElement('div');
      host.setAttribute('data-pquick', '1');
      const presets = (data && data.presets) || [];
      const q = String(query || '').toLowerCase();
      const matched = presets.filter((p) => !q || (p.slug + ' ' + p.title).toLowerCase().indexOf(q) >= 0).slice(0, 8);
      if (!matched.length) return;
      host.appendChild(paletteSection('模板 /pp'));
      for (const p of matched) {
        const row = paletteRow('/pp:' + p.slug + '  ' + p.title, (p.description || '').slice(0, 60), () => {
          expandPresetAndInsert(p.slug, '');
        }, 'var(--dpp-blue)');
        row.setAttribute('data-nav', '1');
        host.appendChild(row);
      }
      list.appendChild(host);
      refreshPalSelection();
    };
    paletteFetch('prompts', '/api/prompts', apply);
  }
  // compact status+action rows for the 全部 tab
  function renderStatusRowsCompact(list) {
    const host = document.createElement('div');
    host.setAttribute('data-actions', '1');
    host.appendChild(paletteSection('状态与动作'));
    const localsList = Array.isArray(cur.locals) ? cur.locals : [];
    const prime = localsList.find((l) => l && l.assessment && (l.assessment.status === 'working' || l.assessment.status === 'possibly_active')) || localsList[0] || null;
    if (prime) {
      const repo = (prime.working_directory || '').split('/').filter(Boolean).pop() || '';
      const branch = prime.gitBranch ? ' @ ' + prime.gitBranch : '';
      const info = el('div', 'dpp-muted', '当前: ' + (prime.title || prime.id || '').slice(0, 42) + ' · ' + repo + branch);
      info.style.cssText = 'padding:3px 10px 6px;font-size:11px;';
      host.appendChild(info);
    }
    const actions = [
      ['排队下轮', '为当前活跃 session 预写下一个 prompt，空闲即续跑', () => {
        const target = prime;
        if (!target) return;
        const text = window.prompt('排队下轮 prompt：');
        if (!text || !text.trim()) return;
        daemonFetch('http://127.0.0.1:' + commandPort() + '/api/chain/add', localWriteInit({ sessionId: target.id, prompt: text.trim() }))
          .then(() => commandFeedback('已排队', '#00ec7e'))
          .catch((e) => { noteCommandFailed('/api/chain/add', e); commandFeedback('排队失败', '#f53b3a'); });
      }, 'var(--dpp-green)'],
      ['沙箱新会话', 'CLI 独占 · macOS Seatbelt 隔离后台会话', () => {
        const text = window.prompt('沙箱会话任务 prompt：');
        if (!text || !text.trim()) return;
        palettePost('/api/cli-bridge/launch-session', { prompt: text.trim(), permissionMode: 'smart', sandbox: true }, '沙箱会话', null);
      }, 'var(--dpp-blue)'],
      ['打开桌面诊断', 'Devin++ 主窗口 · 护航与诊断', () => {
        try { window.open('devinpp://open?tab=boost&sub=diagnostics', '_self'); } catch (e) {}
      }, null],
      ['打开 Devin++ 主窗口', '原生 macOS 窗口 (devinpp://open)', () => {
        try { window.open('devinpp://open', '_self'); } catch (e) {}
      }, null],
    ];
    for (const a of actions) {
      const row = paletteRow(a[0], a[1], a[2], a[3]);
      row.setAttribute('data-nav', '1');
      host.appendChild(row);
    }
    list.appendChild(host);
  }
  // quick-add task action inside 全部 query results
  function renderQuickTaskHint(list, query) {
    const q = String(query || '').trim();
    if (!q) return;
    const row = paletteRow('+ 记为任务: ' + q.slice(0, 44), '创建 T-N 任务并进入任务看板', () => {
      taskPost('/api/tasks', { title: q.slice(0, 200) }, () => {
        window.__devinppPalQuery = '';
        const si = document.querySelector(CMD_PALETTE_SELECTOR + ' [data-role="search"]');
        if (si) si.value = '';
        renderCommandPalette();
      });
    }, 'var(--dpp-amber)');
    row.setAttribute('data-nav', '1');
    list.insertBefore(row, list.firstChild);
  }

  // ---- raycast keyboard selection -------------------------------------------
  function palNavRows() {
    const palette = document.querySelector(CMD_PALETTE_SELECTOR);
    if (!palette) return [];
    return Array.from(palette.querySelectorAll('[data-role="list"] [data-nav]')).filter((node) => node.offsetParent !== null || node.getClientRects().length > 0);
  }
  function refreshPalSelection() {
    const rows = palNavRows();
    rows.forEach((row) => row.classList.remove('dpp-navsel'));
    if (!rows.length) return;
    const sel = Math.max(0, Math.min(window.__devinppPalSel || 0, rows.length - 1));
    window.__devinppPalSel = sel;
    rows[sel].classList.add('dpp-navsel');
  }
  function movePalSelection(delta) {
    const rows = palNavRows();
    if (!rows.length) return;
    window.__devinppPalSel = Math.max(0, Math.min((window.__devinppPalSel || 0) + delta, rows.length - 1));
    refreshPalSelection();
    const rows2 = palNavRows();
    if (rows2[window.__devinppPalSel]) rows2[window.__devinppPalSel].scrollIntoView({ block: 'nearest' });
  }
  function execPalSelection() {
    const rows = palNavRows();
    const row = rows[window.__devinppPalSel || 0];
    if (row) row.click();
  }

  // ---- palette root renderer --------------------------------------------------
  function renderCommandPalette(skipListReset) {
    const palette = document.querySelector(CMD_PALETTE_SELECTOR);
    if (!palette) return;
    const list = palette.querySelector('[data-role="list"]');
    if (!list) return;
    installHudStyle();
    let activeTab = window.__devinppPaletteTab || 'status';
    if (activeTab === 'enhance') activeTab = 'status';
    for (const tabBtn of palette.querySelectorAll('[data-role="tab"]')) {
      tabBtn.classList.toggle('on', tabBtn.getAttribute('data-tab') === activeTab);
    }
    if (window.__devinppPromptEditing && activeTab === 'prompts') return;
    if (skipListReset !== true) {
      list.textContent = '';
    } else {
      list.textContent = '';
    }
    const query = window.__devinppPalQuery || '';
    if (activeTab === 'prompts') {
      renderPromptsStudio(list, query);
    } else if (activeTab === 'tasks') {
      renderTasksView(list, query);
    } else if (activeTab === 'all') {
      renderTasksView(list, query);
      renderPromptsQuick(list, query);
      renderStatusRowsCompact(list);
      renderQuickTaskHint(list, query);
    } else {
      renderStatusView(list);
    }
    refreshPalSelection();
    const fb = window.__devinppFeedback;
    const statusEl = palette.querySelector('[data-role="status"]');
    if (statusEl && fb && Date.now() - fb.at < 8000) {
      statusEl.textContent = fb.text;
      statusEl.style.color = fb.color || 'var(--dpp-fg-muted)';
      statusEl.style.display = 'block';
    }
  }

  // ---- sidebar enrichment (verified ground-truth scraping) -----------------
  function findMount() {
    const aside = document.querySelector('aside') || document.querySelector('[class*="sidebar"]');
    if (aside) return { kind: 'sidebar', el: aside };
    return { kind: 'fallback', el: document.body };
  }
  function renderSidebarPanel() {
    const ID = 'devinpp-hud';
    const mount = findMount();
    let panel = document.getElementById(ID);
    if (!panel) {
      panel = document.createElement('div');
      panel.id = ID;
      panel.setAttribute('data-devinpp-ext', 'sidebar-hud');
      panel.style.cssText = 'margin:6px 8px;padding:8px 10px;border-radius:10px;border:1px solid rgba(255,255,255,0.06);background:rgba(255,255,255,0.02);font-size:12px;line-height:1.5;color:rgba(255,255,255,0.62);';
      mount.el.insertBefore(panel, mount.el.firstChild);
    }
    panel.textContent = '';
    const rows = readSidebarSessions();
    const openUuid = openSessionUuid();
    const cloud = window.__devinppCloud;
    const inSidebar = mount.kind.startsWith('sidebar') && panel.parentElement === mount.el;
  if (inSidebar) {
    let expanded = false;
    try { expanded = localStorage.getItem('devinpp.hud.expanded') === '1'; } catch (e) {}
    // header: brand + org quota truth
    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px;font-weight:500;color:rgba(255,255,255,0.52);cursor:pointer;padding:2px 4px;border-radius:6px;';
    head.title = expanded ? '点击折叠' : '点击展开';
    head.onclick = () => { try { localStorage.setItem('devinpp.hud.expanded', expanded ? '0' : '1'); } catch (e) {} };
    const arrow = document.createElement('span');
    arrow.textContent = expanded ? '▾' : '▸';
    arrow.style.cssText = 'font-size:9px;opacity:0.7;';
    const label = document.createElement('span');
    label.textContent = 'DEVIN++';
    const mid = document.createElement('span');
    mid.style.cssText = 'flex:1;font-weight:400;';
    mid.textContent = rows.length + ' sess';
    head.appendChild(arrow); head.appendChild(label); head.appendChild(mid);
    if (cloud.quota) {
      const q = document.createElement('span');
      const wk = cloud.quota.weekly_percentage;
      q.textContent = '周 ' + wk + '%';
      q.style.color = wk >= 80 ? '#f53b3a' : wk >= 50 ? '#d9a13c' : 'rgba(255,255,255,0.6)';
      q.title = '组织配额（app.devin.ai 计费 API 实测）\\n本周已用: ' + wk + '%' + '\\n今日已用: ' + cloud.quota.daily_percentage + '%' + '\\n周重置: ' + (cloud.quota.weekly_reset_at || '?') + '\\n透支余额: ' + cloud.quota.overage_balance;
      head.appendChild(q);
    }
    panel.appendChild(head);
    if (!expanded) return;
    // open-session detail block — every number traced to the billing API
    if (openUuid && cloud.sessions[openUuid]) {
      const c = cloud.sessions[openUuid];
      const b = c.billing;
      const d = c.detail;
      const det = document.createElement('div');
      det.style.cssText = 'margin:4px 0 8px;padding:10px;border-radius:10px;border:1px solid rgba(255,255,255,0.04);background:rgb(37,37,37);font-size:12px;line-height:1.55;';
      const titleRow = document.createElement('div');
      titleRow.style.cssText = 'font-weight:600;color:rgba(255,255,255,0.85);margin-bottom:2px;';
      titleRow.textContent = '当前: ' + short(d && d.title ? d.title : (rows.find((r) => r.uuid === openUuid) || {}).rowText || openUuid.slice(0, 8), 28);
      det.appendChild(titleRow);
      function kv(k, v, color) {
        const line = document.createElement('div');
        line.style.cssText = 'display:flex;justify-content:space-between;';
        const kk = document.createElement('span');
        kk.style.color = 'rgba(255,255,255,0.45)';
        kk.textContent = k;
        const vv = document.createElement('span');
        vv.textContent = v;
        if (color) vv.style.color = color;
        line.appendChild(kk); line.appendChild(vv);
        det.appendChild(line);
      }
      if (b) {
        kv('ACU 已用', String(b.acu_used) + (b.max_acu_limit ? ' / 限 ' + b.max_acu_limit : ''), acuColor(b.acu_used, b.max_acu_limit));
        if (b.acu_used_including_child_sessions !== b.acu_used) kv('含子会话', String(b.acu_used_including_child_sessions));
        if (b.child_session_count) kv('子会话', String(b.child_session_count));
        if (b.overage_dollars) kv('透支 $', String(b.overage_dollars));
      } else {
        kv('ACU 已用', '读取中…');
      }
      if (d && d.status) kv('状态', d.status);
      panel.appendChild(det);
    }
    // real session rows
    for (const r of rows.slice(0, 8)) {
      const c = cloud.sessions[r.uuid];
      const p = parseRow(r.rowText);
      const rowEl = document.createElement('div');
      rowEl.style.cssText = 'display:flex;align-items:center;gap:7px;padding:6px 8px;border-radius:6px;cursor:default;transition:background-color .12s ease;';
      const billingBits = [];
      if (c && c.billing) {
        billingBits.push('ACU: ' + c.billing.acu_used + (c.billing.max_acu_limit ? ' / 限额 ' + c.billing.max_acu_limit : ''));
        if (c.billing.acu_used_including_child_sessions !== c.billing.acu_used) billingBits.push('含子会话: ' + c.billing.acu_used_including_child_sessions);
        if (c.billing.overage_dollars) billingBits.push('透支: $' + c.billing.overage_dollars);
      } else {
        billingBits.push('ACU: 读取中或未拉取');
      }
      const burnLine = burnTitle(r.uuid);
      if (burnLine) billingBits.push(burnLine);
      rowEl.title = p.title + '\\n' + (p.status ? '侧栏状态: ' + p.status + '\\n' : '') + billingBits.join('\\n') + '\\nuuid: ' + r.uuid + '\\n数据源: app.devin.ai 计费 API（渲染进程内实测认证）';
      rowEl.onmouseenter = () => { rowEl.style.background = 'rgba(255,255,255,0.03)'; };
      rowEl.onmouseleave = () => { rowEl.style.background = ''; };
      const active = r.uuid === openUuid;
      const dot = document.createElement('span');
      const busy = /working/i.test(p.status);
      const failed = /failed/i.test(p.status);
      dot.style.cssText = 'width:6px;height:6px;border-radius:50%;flex-shrink:0;background:' + (failed ? '#f53b3a' : busy ? '#00ec7e' : 'rgba(255,255,255,0.28)') + ';';
      const name = document.createElement('span');
      name.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:rgba(255,255,255,' + (active ? '0.95' : '0.75') + ');' + (active ? 'font-weight:600;' : '');
      name.textContent = short(p.title || r.uuid.slice(0, 10), 22);
      const meta = document.createElement('span');
      meta.style.cssText = 'flex-shrink:0;font-size:11px;color:rgba(255,255,255,0.45);';
      if (c && c.billing) {
        meta.textContent = c.billing.acu_used + ' ACU';
        meta.style.color = acuColor(c.billing.acu_used, c.billing.max_acu_limit);
      } else {
        meta.textContent = '…';
      }
      rowEl.appendChild(dot); rowEl.appendChild(name); rowEl.appendChild(meta);
      rowEl.onclick = () => { const a = r.el ? r.el.querySelector('a[href*=\\"' + r.uuid + '\\"]') : null; if (a) a.click(); };
      rowEl.style.cursor = 'pointer';
      panel.appendChild(rowEl);
    }
    // local sessions — passive monitoring, expandable detail, live-merge from devinpp ledger
    const locals = (cur && cur.locals) || [];
    if (locals.length) {
      const selKey = 'devinpp.hud.localSel';
      let sel = null;
      try { sel = localStorage.getItem(selKey); } catch (e) {}
      const lhead = document.createElement('div');
      lhead.style.cssText = 'margin-top:10px;padding:8px 4px 4px;border-top:1px solid rgba(255,255,255,0.04);font-size:12px;font-weight:500;color:rgba(255,255,255,0.52);display:flex;justify-content:space-between;';
      const lhl = document.createElement('span');
      lhl.textContent = '本地 SESSION · ' + locals.length;
      lhead.appendChild(lhl);
      lhead.title = '数据源: sessions.db（只读被动监控）+ devinpp watch ledger（实时指标）';
      panel.appendChild(lhead);
      const ledgerBySess = {};
      for (const ls of ((cur && cur.sessions) || [])) ledgerBySess[ls.id || ''] = ls;
      function fmtNum(n) { return n >= 1000 ? (n / 1000).toFixed(1).replace(/\\.0$/, '') + 'k' : String(n); }
      function fmtDur(sec) { if (sec < 60) return sec + 's'; if (sec < 3600) return Math.floor(sec / 60) + 'm' + (sec % 60 ? ' ' + (sec % 60) + 's' : ''); return Math.floor(sec / 3600) + 'h ' + Math.floor((sec % 3600) / 60) + 'm'; }
      for (const l of locals.slice(0, 5)) {
        const liveRaw = ledgerBySess[l.id] || null;
        const live = liveRaw && (liveRaw.ctx || liveRaw.turn) ? liveRaw : null;
        const lrow = document.createElement('div');
        lrow.style.cssText = 'display:flex;align-items:center;gap:7px;padding:6px 8px;border-radius:6px;cursor:pointer;transition:background-color .12s ease;';
        const ldot = document.createElement('span');
        const assessment = l.assessment || {};
        const status = assessment.status || 'unknown';
        const isActive = status === 'possibly_active';
        const needsRescue = status === 'needs_rescue';
        const statusColor = needsRescue ? '#d9a13c' : isActive ? 'rgba(255,255,255,0.52)' : status === 'at_risk' ? '#d9a13c' : 'rgba(255,255,255,0.28)';
        ldot.style.cssText = 'width:6px;height:6px;border-radius:50%;flex-shrink:0;background:' + statusColor + ';';
        const lname = document.createElement('span');
        lname.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:rgba(255,255,255,0.75);';
        lname.textContent = short(l.title || l.id, 20);
        const lmeta = document.createElement('span');
        lmeta.style.cssText = 'flex-shrink:0;font-size:11px;color:rgba(255,255,255,0.45);';
        const rescue = rescueInfo(l.id);
        lmeta.textContent = assessment.label || (l.tokens ? fmtNum(l.tokens) + ' 峰值前文' : '—');
        lrow.appendChild(ldot); lrow.appendChild(lname);
        if (l.repoName) {
          const repo = document.createElement('span');
          repo.textContent = short(String(l.repoName) + (l.gitBranch ? '@' + String(l.gitBranch) : ''), 18);
          repo.title = l.working_directory || '';
          repo.style.cssText = 'flex-shrink:0;font-size:9px;color:rgba(255,255,255,0.48);border:1px solid rgba(255,255,255,0.07);border-radius:999px;padding:1px 5px;background:rgba(255,255,255,0.025);';
          lrow.appendChild(repo);
        }
        if (l.unread === true) {
          const unread = document.createElement('span');
          unread.textContent = '未读';
          unread.title = 'Marked unread / needs follow-up';
          unread.style.cssText = 'flex-shrink:0;font-size:9px;color:#d9a13c;border:1px solid rgba(217,161,60,0.22);border-radius:999px;padding:1px 5px;background:rgba(217,161,60,0.08);';
          lrow.appendChild(unread);
        }
        lrow.appendChild(lmeta);
        if (rescue) {
          const rbadge = document.createElement('span');
          rbadge.textContent = rescue.label;
          rbadge.title = rescue.title;
          rbadge.style.cssText = 'flex-shrink:0;border-radius:999px;padding:1px 5px;font-size:9px;line-height:14px;color:' + (rescue.color || 'rgba(255,255,255,0.52)') + ';background:rgba(255,255,255,0.035);border:1px solid rgba(255,255,255,0.06);';
          lrow.appendChild(rbadge);
        }
        if (l.burn && l.burn.level !== 'none') {
          const bbadge = document.createElement('span');
          bbadge.textContent = '烧速 ' + fmtNum(l.burnWindow && l.burnWindow.totalTokens || 0);
          bbadge.title = (l.burn.reasons || []).join('\\n');
          bbadge.style.cssText = 'flex-shrink:0;border-radius:999px;padding:1px 5px;font-size:9px;line-height:14px;color:' + (l.burn.level === 'critical' ? '#f53b3a' : '#d9a13c') + ';background:rgba(255,255,255,0.035);border:1px solid rgba(255,255,255,0.06);';
          lrow.appendChild(bbadge);
        }
        if (rescue && rescue.kind === 'pending') {
          window.__devinppArm = window.__devinppArm || {};
          const cancelKey = 'cancel:' + l.id;
          const armedNow = () => (window.__devinppArm[cancelKey] || 0) > Date.now() - 8000;
          const cancel = document.createElement('button');
          cancel.type = 'button';
          cancel.textContent = armedNow() ? '确认取消' : '取消';
          cancel.title = '取消这个 session 尚未发送的自动续跑。已发送给模型的 prompt 无法撤回；第一次点击仅确认。';
          cancel.style.cssText = 'flex-shrink:0;border:1px solid rgba(255,255,255,0.08);border-radius:6px;background:rgba(255,255,255,0.025);color:' + (armedNow() ? '#f53b3a' : 'rgba(255,255,255,0.52)') + ';font-size:9px;padding:1px 4px;cursor:pointer;';
          cancel.onclick = (ev) => {
            ev.stopPropagation();
            if (!armedNow()) {
              window.__devinppArm[cancelKey] = Date.now();
              cancel.textContent = '确认取消';
              return;
            }
            delete window.__devinppArm[cancelKey];
            cancel.disabled = true;
            cancel.textContent = '取消中';
            daemonFetch('http://127.0.0.1:' + (cur && cur.port || 3426) + '/api/queue/cancel', {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-devinpp-token': String((cur && cur.localWriteToken) || '') },
              body: JSON.stringify({ sessionId: l.id }),
            })
              .then(async (r) => {
                const body = await r.json().catch(() => ({}));
                cancel.textContent = r.ok && body.cancelled ? '已取消' : '失败';
                if (!r.ok || !body.cancelled) cancel.disabled = false;
              })
              .catch(() => { cancel.textContent = '失败'; cancel.disabled = false; });
          };
          lrow.appendChild(cancel);
        }
        const prio = document.createElement('button');
        prio.type = 'button';
        const currentPriority = Number(l.priority ?? 50);
        prio.textContent = 'P' + currentPriority;
        prio.title = '续跑优先级。点击在 P100/P90/P50/P10/P0 间切换；P0 表示不自动续跑。撞限流墙时高优先级先恢复。';
        prio.style.cssText = 'flex-shrink:0;border:1px solid rgba(255,255,255,0.08);border-radius:6px;background:rgba(255,255,255,0.025);color:rgba(255,255,255,0.52);font-size:9px;padding:1px 4px;cursor:pointer;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;';
        prio.onclick = (ev) => {
          ev.stopPropagation();
          const order = [100, 90, 50, 10, 0];
          const idx = order.indexOf(currentPriority);
          const next = order[(idx + 1) % order.length];
          prio.disabled = true;
          daemonFetch('http://127.0.0.1:' + (cur && cur.port || 3426) + '/api/priority', localWriteInit({ sessionId: l.id, priority: next }))
            .then(() => { prio.textContent = 'P' + next; prio.disabled = false; })
            .catch(() => { prio.textContent = 'P' + currentPriority; prio.disabled = false; });
        };
        lrow.appendChild(prio);
        if ((needsRescue || isActive) && !(liveRaw && liveRaw.watching)) {
          window.__devinppArm = window.__devinppArm || {};
          const armKey = 'take:' + l.id;
          const armedNow = () => (window.__devinppArm[armKey] || 0) > Date.now() - 8000;
          const take = document.createElement('button');
          take.type = 'button';
          take.textContent = armedNow() ? '确认中断' : '接管';
          take.title = armedNow()
            ? '再次点击会强制关闭当前 ACP/Desktop 句柄；若 session 正在生成，当前回合会被取消。确认后开始 watch。'
            : '检测到最近 5 分钟内有活动。强制接管可能取消正在生成的回合；第一次点击仅进入确认状态。';
          take.style.cssText = 'flex-shrink:0;border:1px solid rgba(255,255,255,0.08);border-radius:6px;background:rgba(255,255,255,0.035);color:' + (armedNow() ? '#f53b3a' : 'rgba(255,255,255,0.72)') + ';font-size:10px;padding:1px 5px;cursor:pointer;';
          take.onclick = (ev) => {
            ev.stopPropagation();
            if (!armedNow()) {
              window.__devinppArm[armKey] = Date.now();
              take.textContent = '确认中断';
              return;
            }
            delete window.__devinppArm[armKey];
            take.disabled = true;
            take.textContent = '启动…';
            daemonFetch('http://127.0.0.1:' + (cur && cur.port || 3426) + '/api/watch?force=1&session=' + encodeURIComponent(l.id), localWriteInit())
              .then(async (r) => {
                const body = await r.json().catch(() => ({}));
                take.textContent = !r.ok ? '失败' : body.pending ? '启动中' : '已接管';
              })
              .catch(() => { take.textContent = '失败'; });
          };
          lrow.appendChild(take);
        }
        lrow.onmouseenter = () => { lrow.style.background = 'rgba(255,255,255,0.03)'; };
        lrow.onmouseleave = () => { lrow.style.background = ''; };
        lrow.onclick = () => {
          try { localStorage.setItem(selKey, sel === l.id ? '' : l.id); } catch (e) {}
        };
        panel.appendChild(lrow);
        if (sel === l.id) {
          const det = document.createElement('div');
          det.style.cssText = 'margin:2px 0 8px;padding:10px;border-radius:10px;border:1px solid rgba(255,255,255,0.04);background:rgb(37,37,37);font-size:12px;line-height:1.55;';
          function kv(k, v, color, tip) {
            const line = document.createElement('div');
            line.style.cssText = 'display:flex;justify-content:space-between;';
            const kk = document.createElement('span');
            kk.style.color = 'rgba(255,255,255,0.45)';
            kk.textContent = k;
            const vv = document.createElement('span');
            vv.textContent = v;
            if (color) vv.style.color = color;
            if (tip) line.title = tip;
            line.appendChild(kk); line.appendChild(vv);
            det.appendChild(line);
          }
          kv('模型', l.model || '?');
          if (assessment.label) kv('状态', assessment.label + (assessment.confidence ? ' · ' + (assessment.confidence === 'observed' ? '观测' : '推断') : ''), statusColor, (assessment.evidence || []).join('\\n'));
          if (l.tokens) {
            kv('峰值前文', fmtNum(l.tokens) + ' tokens', null, 'MAX(num_tokens_preceding) 原值；不是精确最终 ctx，精确值需 usage_update');
            const ctxWin = l.contextWindow || null;
            if (ctxWin) {
              const pct = Math.min(100, Math.round((l.tokens / ctxWin) * 100));
              const barWrap = document.createElement('div');
              barWrap.style.cssText = 'height:3px;border-radius:999px;background:rgba(255,255,255,0.06);margin:4px 0 6px;overflow:hidden;';
              const bar = document.createElement('div');
              bar.style.cssText = 'height:100%;width:' + pct + '%;background:' + (pct > 80 ? '#f53b3a' : pct > 50 ? '#d9a13c' : 'rgba(255,255,255,0.45)') + ';';
              barWrap.appendChild(bar);
              barWrap.title = '占已知上下文窗口 ' + fmtNum(ctxWin) + ' 的 ' + pct + '%（窗口来自 usage_update 或官方模型目录）';
              det.appendChild(barWrap);
            }
          }
          if (l.turns) kv('消息轮次', String(l.turns));
          if (l.durationSec > 30) kv('运行时长', fmtDur(l.durationSec));
          if (l.tokensPerMin) kv('token 速率', '~' + fmtNum(l.tokensPerMin) + '/min', null, '被动估算: 累计 token ÷ 活跃时长 — 非生成速度，真实 TPS 需 watch');
          if (live) {
            if (live.turn) kv('实时 TPS', live.turn.tps != null ? String(Math.round(live.turn.tps)) : '—', '#00ec7e', '来自 devinpp watch 实时流（usage_update 原值）');
            if (live.turn && live.turn.ttftMs != null) kv('TTFT', live.turn.ttftMs + ' ms');
            if (live.ctx && live.ctx.cache != null) kv('cache 命中', fmtNum(live.ctx.cache), null, '缓存命中不计入新鲜输入 — 省钱关键指标');
            if (live.ctx && live.ctx.used != null) kv('ctx 占用', fmtNum(live.ctx.used) + ' / ' + fmtNum(live.ctx.size || 262000));
          }
          const isFree = l.modelFree === true;
          kv('ACU 费用', isFree ? '0（官方免费模型）' : '未知 — 本地 session 计费未在任何 API 暴露', isFree ? '#00ec7e' : '#d9a13c', isFree ? '官方模型目录确认免费 — 但消耗速率限制额度，多开会话会互相挤占' : '诚实边界: 无数据源，不做推断');
          kv('额度影响', isFree ? '占用免费模型并发/速率份额' : '?', null, '免费模型限额是按 org 共享的 — 并行 session 会互相触发 429');
          if (rescue) kv('自动续跑', rescue.label, rescue.color, rescue.title);
          kv('缓存保温', l.cacheKeepaliveAuto ? ((cur.features || {}).cacheKeepalive ? '自动开启 · 实验' : '已开启 · 全局关闭') : '关闭/可手动', l.cacheKeepaliveAuto ? '#d9a13c' : null, '实验功能：保温是真实可见的最小 OK prompt，会占用免费模型速率份额');
          if (isFree || l.cacheKeepaliveAuto) {
            window.__devinppArm = window.__devinppArm || {};
            const cacheRow = document.createElement('div');
            cacheRow.style.cssText = 'margin-top:8px;display:flex;gap:6px;align-items:center;';
            const warm = document.createElement('button');
            warm.type = 'button';
            warm.textContent = '保温一次';
            warm.title = '排队一条真实可见的最小 OK prompt，尝试刷新 prompt cache';
            warm.style.cssText = 'height:24px;border:1px solid rgba(255,255,255,0.1);border-radius:6px;background:rgba(255,255,255,0.05);color:rgba(255,255,255,0.78);font-size:11px;padding:0 8px;cursor:pointer;';
            warm.onclick = (ev) => {
              ev.stopPropagation();
              const armKey = 'cache-warm-' + l.id;
              if (!((window.__devinppArm[armKey] || 0) > Date.now() - 8000)) {
                window.__devinppArm[armKey] = Date.now();
                warm.textContent = '确认保温';
                return;
              }
              delete window.__devinppArm[armKey];
              warm.disabled = true;
              daemonFetch('http://127.0.0.1:' + (cur && cur.port || 3426) + '/api/cache-keepalive', localWriteInit({ sessionId: l.id }))
                .then(() => { warm.textContent = '已排队'; })
                .catch(() => { warm.textContent = '失败'; warm.disabled = false; });
            };
            const auto = document.createElement('button');
            auto.type = 'button';
            auto.textContent = l.cacheKeepaliveAuto ? '关闭自动' : '自动保温';
            auto.title = '实验：只对这个 session 自动保温；每条都是真实 prompt';
            auto.style.cssText = warm.style.cssText + (l.cacheKeepaliveAuto ? 'color:#ffb340;border-color:rgba(255,159,10,0.18);' : '');
            auto.onclick = (ev) => {
              ev.stopPropagation();
              const next = !(l.cacheKeepaliveAuto === true);
              const armKey = 'cache-auto-' + l.id;
              if (next && !((window.__devinppArm[armKey] || 0) > Date.now() - 8000)) {
                window.__devinppArm[armKey] = Date.now();
                auto.textContent = '确认自动';
                return;
              }
              delete window.__devinppArm[armKey];
              auto.disabled = true;
              daemonFetch('http://127.0.0.1:' + (cur && cur.port || 3426) + '/api/cache-keepalive', localWriteInit({ sessionId: l.id, auto: next }))
                .then(() => { auto.textContent = next ? '已开启' : '已关闭'; })
                .catch(() => { auto.textContent = '失败'; auto.disabled = false; });
            };
            if (isFree) cacheRow.appendChild(warm);
            cacheRow.appendChild(auto);
            det.appendChild(cacheRow);
          }
          if ((l.watching || isActive || needsRescue) && cur.features && cur.features.rescueQueue !== false) {
            const steer = document.createElement('div');
            steer.style.cssText = 'margin-top:8px;display:flex;gap:6px;align-items:center;';
            const input = document.createElement('input');
            input.placeholder = '转向/补充指令（活动回合下一步读取）';
            input.style.cssText = 'flex:1;min-width:0;height:26px;box-sizing:border-box;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:6px;color:rgba(255,255,255,0.9);font-size:12px;padding:0 8px;outline:none;';
            const send = document.createElement('button');
            send.type = 'button';
            send.textContent = '转向/发送';
            send.title = '使用官方 steering：活动回合会在下一步读取；若 session 未运行，则作为下一条 prompt 发送。发送前会经过 cost-guard。';
            send.style.cssText = 'height:26px;border:1px solid rgba(255,255,255,0.1);border-radius:6px;background:rgba(255,255,255,0.06);color:rgba(255,255,255,0.9);font-size:11px;font-weight:500;padding:0 8px;cursor:pointer;';
            send.onclick = (ev) => {
              ev.stopPropagation();
              const text = input.value.trim();
              if (!text) return;
              send.disabled = true;
              daemonFetch('http://127.0.0.1:' + (cur && cur.port || 3426) + '/api/steer', localWriteInit({ sessionId: l.id, text }))
                .then(async (response) => {
                  const body = await response.json().catch(() => ({}));
                  if (!response.ok) {
                    const error = String(body.error || ('HTTP ' + response.status));
                    if (/running|in progress|active turn|current turn|already.*turn|回合|运行中/i.test(error)) throw new Error(error + '；当前回合仍在运行，请点击“排队下轮”');
                    throw new Error(error);
                  }
                  send.textContent = '已发送'; input.value = '';
                })
                .catch((error) => { send.textContent = '失败'; send.disabled = false; alert('转向/发送失败：' + (error && error.message || error)); });
            };
            const queueNext = document.createElement('button');
            queueNext.type = 'button';
            queueNext.textContent = '排队下轮';
            queueNext.title = '当前回合正在运行或 Desktop 阻止输入时，把这条 prompt 排入 FIFO chain，结束后自动续跑';
            queueNext.style.cssText = send.style.cssText;
            queueNext.onclick = (ev) => {
              ev.stopPropagation();
              if (!queueNextPrompt(l.id, input.value, (error) => {
                queueNext.textContent = error ? '失败' : '已排队';
                queueNext.disabled = Boolean(error);
                if (!error) input.value = '';
              })) return;
            };
            steer.appendChild(input); steer.appendChild(send); steer.appendChild(queueNext);
            det.appendChild(steer);
          }
          if (assessment.label === '冷却待救') {
            const cool = document.createElement('div');
            cool.style.cssText = 'margin-top:8px;padding:8px;border-radius:8px;border:1px solid rgba(255,159,10,0.18);background:rgba(255,159,10,0.07);color:#ffb340;font-size:12px;display:flex;justify-content:space-between;gap:8px;align-items:center;';
            const txt = document.createElement('span');
            txt.textContent = '冷却恢复：daemon watcher 已武装自动恢复；也可排队自定义恢复词';
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = '排队恢复';
            btn.style.cssText = 'height:24px;border:1px solid rgba(255,159,10,0.22);border-radius:6px;background:rgba(255,159,10,0.1);color:#ffb340;font-size:11px;font-weight:500;padding:0 8px;cursor:pointer;';
            btn.onclick = (ev) => {
              ev.stopPropagation();
              btn.disabled = true;
              daemonFetch('http://127.0.0.1:' + (cur && cur.port || 3426) + '/api/queue', localWriteInit({ sessionId: l.id }))
                .then(() => { btn.textContent = '已排队'; })
                .catch(() => { btn.textContent = '失败'; btn.disabled = false; });
            };
            cool.appendChild(txt); cool.appendChild(btn);
            det.appendChild(cool);
          }
          const srcline = document.createElement('div');
          srcline.style.cssText = 'margin-top:4px;font-size:10px;color:rgba(255,255,255,0.3);';
          srcline.textContent = '数据源: sessions.db 被动读取' + (live ? ' + devinpp 实时流' : '') + ' · 最近活动 ' + new Date((l.last_node_at || l.created_at) * 1000).toLocaleTimeString();
          det.appendChild(srcline);
          panel.appendChild(det);
        }
      }
    }
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.style.cssText = 'color:rgba(255,255,255,0.35);font-size:11px;';
      empty.textContent = '侧栏无 session（或仍在加载）';
      panel.appendChild(empty);
    }
  } else {
    function item(text, color, title) {
      const el = document.createElement('span');
      el.style.cssText = 'display:inline-flex;align-items:center;height:22px;padding:0 5px;';
      if (color) el.style.color = color;
      if (title) el.title = title;
      el.appendChild(document.createTextNode(text));
      return el;
    }
    panel.appendChild(item('Devin++', 'rgba(255,255,255,0.55)'));
    let total = 0;
    let counted = 0;
    for (const r of rows.slice(0, 6)) {
      const c = cloud.sessions[r.uuid];
      const p = parseRow(r.rowText);
      if (c && c.billing) { total += c.billing.acu_used; counted++; }
      panel.appendChild(item(short(r.title || p.title || r.uuid.slice(0, 8), 14) + (c && c.billing ? ' ' + c.billing.acu_used : ''), null, r.rowText));
    }
    panel.appendChild(item(total + ' ACU' + (counted ? '' : '?'), total === 0 && counted ? '#00ec7e' : '#d9a13c', '已证实 ACU 合计（仅计数有计费数据的 session）'));
    if (cloud.quota) panel.appendChild(item('周 ' + cloud.quota.weekly_percentage + '%', cloud.quota.weekly_percentage >= 80 ? '#f53b3a' : null));
  }
  }

  // ---- tick-time data-plane scheduling ---------------------------------------
  function runDataPlane() {
    const rows = readSidebarSessions();
    const openUuid = openSessionUuid();
    const now = Date.now();
    for (const r of rows.slice(0, 8)) {
      const c = cloud.sessions[r.uuid];
      if (!c || now - c.at > 60000) {
        cloud.sessions[r.uuid] = { at: now, billing: c ? c.billing : null, detail: c ? c.detail : null };
        cloudFetch('billing/usage/session/devin-' + r.uuid, (d) => { cloud.sessions[r.uuid].billing = d; });
        if (r.uuid === openUuid) cloudFetch('sessions/devin-' + r.uuid, (d) => { cloud.sessions[r.uuid].detail = d; });
      }
    }
    const orgEntry = performance.getEntriesByType('resource').map((e) => e.name).find((n) => /\\/api\\/org-[0-9a-f-]+\\//.test(n) || /\\/api\\/organizations\\/org-[0-9a-f-]+/.test(n));
    const orgM = orgEntry ? orgEntry.match(/\\/(org-[0-9a-f-]+)\\//) : null;
    const org = orgM ? orgM[1] : null;
    if (org && now - cloud.quotaAt > 120000) {
      cloud.quotaAt = now;
      cloudFetch(org + '/billing/quota/usage', (d) => { cloud.quota = d; });
    }
    if (org && now - (cloud.automationsAt || 0) > 120000) {
      cloud.automationsAt = now;
      cloudFetch(org + '/automations', (d) => { cloud.automations = Array.isArray(d) ? d : (d && d.automations) || []; });
    }
    if (org && (!cloud.actionPollAt || now - cloud.actionPollAt > 5000)) {
      cloud.actionPollAt = now;
      pollCloudActions((cur && cur.port) || 3426, org);
    }
    if (!cloud.reportedAt || now - cloud.reportedAt > 30000) {
      cloud.reportedAt = now;
      const snapshot = {
        at: new Date(now).toISOString(),
        source: 'desktop-renderer',
        orgId: org,
        quota: cloud.quota,
        automations: cloud.automations || [],
        sessions: rows.slice(0, 8).map((r) => {
          const c = cloud.sessions[r.uuid] || {};
          const p = parseRow(r.rowText);
          return {
            uuid: r.uuid,
            title: r.title || p.title,
            sidebarStatus: r.status || p.status,
            open: r.uuid === openUuid,
            acuUsed: c.billing ? c.billing.acu_used : null,
            acuUsedIncludingChildren: c.billing ? c.billing.acu_used_including_child_sessions : null,
            acuSinceReset: c.billing ? c.billing.acu_used_since_last_reset : null,
            acuLimit: c.billing ? c.billing.max_acu_limit : null,
            childSessionCount: c.billing ? c.billing.child_session_count : null,
            descendantSessions: c.billing && Array.isArray(c.billing.descendant_sessions) ? c.billing.descendant_sessions.length : null,
            descendants: c.billing && Array.isArray(c.billing.descendant_sessions) ? c.billing.descendant_sessions.map((d) => ({
              id: String(d.devin_id || '').replace(/^devin-/, ''),
              parentId: String(d.parent_devin_id || '').replace(/^devin-/, ''),
              title: d.title || null,
              acuUsed: d.acu_used ?? null,
              overageDollars: d.overage_dollars ?? null,
            })) : [],
            overageDollars: c.billing ? c.billing.overage_dollars : null,
            overageIncludingChildren: c.billing ? c.billing.overage_dollars_including_child_sessions : null,
          };
        }),
      };
      daemonFetch('http://127.0.0.1:' + ((cur && cur.port) || 3426) + '/api/cloud', localWriteInit(snapshot)).catch(() => {});
    }
    scanDesktopRateLimitNotification();
    const mwCache = window.__devinppMiddleware = window.__devinppMiddleware || { at: 0, data: null };
    if (!mwCache.at || now - mwCache.at > 30000) {
      mwCache.at = now;
      daemonFetch('http://127.0.0.1:' + ((cur && cur.port) || 3426) + '/api/middleware', localReadInit())
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (d) mwCache.data = d; })
        .catch(() => {});
    }
    const burnCache = window.__devinppCloudBurn;
    if (!burnCache.busy && (!burnCache.at || now - burnCache.at > 300000) && now - burnCache.triedAt > 30000) {
      burnCache.busy = true;
      burnCache.triedAt = now;
      daemonFetch('http://127.0.0.1:' + ((cur && cur.port) || 3426) + '/api/cloud-usage', localReadInit())
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (d) { burnCache.data = d; burnCache.at = now; } })
        .catch(() => {})
        .finally(() => { burnCache.busy = false; });
    }
    const usageCache = window.__devinppLocalUsage;
    if (!usageCache.busy && (!usageCache.at || now - usageCache.at > 300000) && now - usageCache.triedAt > 30000) {
      usageCache.busy = true;
      usageCache.triedAt = now;
      daemonFetch('http://127.0.0.1:' + ((cur && cur.port) || 3426) + '/api/usage', localReadInit())
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (d) { usageCache.data = d; usageCache.at = now; } })
        .catch(() => {})
        .finally(() => { usageCache.busy = false; });
    }
  }
  // ---- runtime object ---------------------------------------------------------
  const runtime = {
    version: '__DPP_VERSION__',
    applyState(nextState) {
      window.__devinppStatePushAt = Date.now();
      cur = nextState || {};
      window.__devinppPasteFixState = cur;
      window.__devinppCmdPaletteState = cur;
      if (cur && cur.features && cur.features.hud === false) {
        const off = document.getElementById('devinpp-hud');
        if (off) off.remove();
        const offDock = document.getElementById('devinpp-dock');
        if (offDock) offDock.remove();
        const offPalette = document.querySelector('#devinpp-cmd-palette');
        if (offPalette) offPalette.remove();
        return 'devinpp-hud-disabled';
      }
      installHudStyle();
      ensureDock();
      ensureCommandPalette();
      updateDock();
      // hidden-window polling stops here: the data plane and sidebar scan fetch
      // and re-render every 3s daemon tick — skip that work while the page is
      // hidden. state bookkeeping above still runs so the HUD comes back fresh.
      if (!document.hidden) {
        try { runDataPlane(); } catch (e) {}
        try { renderSidebarPanel(); } catch (e) {}
      }
      if (commandPaletteOpen() && !window.__devinppPromptEditing) {
        try { renderCommandPalette(); } catch (e) {}
      }
      return 'devinpp-hud-ok';
    },
    openPopover(tab) { openCommandPalette(tab); },
    closePopover() { closeCommandPalette(); },
    insertIntoComposer,
    findDevinComposer,
  };
  installComposerExpandHook();
  installCommandPaletteHotkey();
  installTasksPolling();
  installDismissal();
  // offline watchdog: applyState-driven updateDock stops when the daemon dies,
  // so a self-powered 5s tick is what lets the offline pill ever appear. it is
  // the one timer that keeps ticking while the page is hidden — offline has to
  // still surface — but it only touches the dock DOM, never the network.
  {
    const prevWatchdog = window.__devinppOfflineWatchdog;
    if (prevWatchdog) { try { window.clearInterval(prevWatchdog); } catch (e) {} }
    if (window.__devinppOfflineWatchdog === prevWatchdog) window.__devinppOfflineWatchdog = null;
    if (typeof window.setInterval === 'function') {
      const timer = window.setInterval(() => {
        if (staleGeneration()) {
          try { window.clearInterval(timer); } catch (e) {}
          if (window.__devinppOfflineWatchdog === timer) window.__devinppOfflineWatchdog = null;
          return;
        }
        try { updateDock(); } catch (e) {}
      }, 5000);
      window.__devinppOfflineWatchdog = timer;
    }
  }
  diagnosticsLog('hud.installed', { version: VERSION });
  return runtime;
  }
  // ---- bootstrap: install or reuse versioned runtime ---------------------------
  try {
    let rt = null;
    try { rt = window.__devinppRuntime || null; } catch (e) { rt = null; }
    if (!rt || rt.version !== VERSION) {
      rt = installRuntime();
      window.__devinppRuntime = rt;
    }
    const result = rt.applyState(state);
    return result === 'devinpp-hud-disabled' ? 'devinpp-hud-disabled' : 'devinpp-hud-ok';
  } catch (err) {
    return 'devinpp-hud-error: ' + String(err && err.message || err).slice(0, 200);
  }
})(STATE_PLACEHOLDER)

`;

export const HUD_RUNTIME_VERSION = createHash('sha256').update(HUD_PAYLOAD_RAW).digest('hex').slice(0, 12);
export const HUD_PAYLOAD = HUD_PAYLOAD_RAW.replaceAll('__DPP_VERSION__', HUD_RUNTIME_VERSION);

export function buildExpression(state: unknown): string {
  return HUD_PAYLOAD.replace('STATE_PLACEHOLDER', () => JSON.stringify(state));
}

export function buildDeltaExpression(compactState: unknown): string {
  return 'window.__devinppRuntime && window.__devinppRuntime.version === "' + HUD_RUNTIME_VERSION + '" ? window.__devinppRuntime.applyState(' + JSON.stringify(compactState) + ') : "devinpp-need-install"';
}

// compact projection: strips transcripts and heavy fields so the 3s delta eval
// stays small; the hud only reads these keys.
export function compactHudState(appState: any): unknown {
  if (!appState || typeof appState !== 'object') return appState;
  const slimLocal = (l: any) => l && typeof l === 'object' ? {
    id: l.id, title: l.title, repoName: l.repoName, gitBranch: l.gitBranch,
    working_directory: l.working_directory, cwd: l.cwd, model: l.model,
    assessment: l.assessment ? { status: l.assessment.status, label: l.assessment.label } : null,
    liveHook: l.liveHook ? {
      state: l.liveHook.state, toolName: l.liveHook.toolName, toolSummary: l.liveHook.toolSummary,
      doomLoop: l.liveHook.doomLoop ? { active: l.liveHook.doomLoop.active } : null,
    } : null,
    tokens: l.tokens, contextWindow: l.contextWindow, watching: l.watching, lockOwner: l.lockOwner,
    unread: l.unread, priority: l.priority, cacheKeepaliveAuto: l.cacheKeepaliveAuto,
    last_node_at: l.last_node_at, last_activity_at: l.last_activity_at, created_at: l.created_at,
    status: l.status, sessionStatus: l.sessionStatus,
  } : l;
  return {
    port: appState.port,
    localWriteToken: appState.localWriteToken,
    features: appState.features,
    policy: appState.policy,
    ped: appState.ped,
    injectorState: appState.injectorState,
    runtimeHealth: appState.runtimeHealth,
    autoTakeover: appState.autoTakeover,
    officialCloud: appState.officialCloud,
    locals: Array.isArray(appState.locals) ? appState.locals.slice(0, 24).map(slimLocal) : [],
    sessions: Array.isArray(appState.sessions) ? appState.sessions.slice(0, 24).map((s: any) => s && typeof s === 'object' ? {
      id: s.id, title: s.title, status: s.status, priority: s.priority, watching: s.watching,
    } : s) : [],
    queue: Array.isArray(appState.queue) ? appState.queue.slice(0, 24) : [],
    dispatching: Array.isArray(appState.dispatching) ? appState.dispatching : [],
    pendingInteractions: Array.isArray(appState.pendingInteractions) ? appState.pendingInteractions.length : 0,
    activeTurns: Array.isArray(appState.activeTurns) ? appState.activeTurns.length : 0,
  };
}

interface CdpTarget {
  type: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

export async function findWorkbenchTarget(port: number): Promise<CdpTarget | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
    const targets = (await res.json()) as CdpTarget[];
    return targets.find((t) => t.type === 'page' && t.url.startsWith('vscode-file://')) ?? null;
  } catch {
    return null;
  }
}

export class CdpInjector {
  state: InjectorState = 'detached';
  lastError?: string;
  #port: number;
  #timer: ReturnType<typeof setInterval> | null = null;
  #ticking = false;
  #generation = 0;
  #getState: () => Promise<unknown>;
  #msgId = 0;
  #ws: WebSocket | null = null;
  #wsUrl: string | null = null;
  #wsReady = false;
  #pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();

  constructor(port: number, getState: () => Promise<unknown>) {
    this.#port = port;
    this.#getState = getState;
  }

  start(intervalMs = 3000) {
    if (this.#timer) return;
    this.#timer = setInterval(() => void this.tick(), intervalMs);
    void this.tick();
  }

  stop() {
    this.#generation += 1; // invalidate any in-flight tick so it cannot reopen a socket or overwrite state
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.state = 'detached';
    this.#closeWs();
  }

  #closeWs() {
    for (const entry of this.#pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('ws closed'));
    }
    this.#pending.clear();
    if (this.#ws) {
      try { this.#ws.close(); } catch {
      }
    }
    this.#ws = null;
    this.#wsUrl = null;
    this.#wsReady = false;
  }

  // persistent socket: reconnect only when target url changes or socket dies
  #ensureWs(wsUrl: string): Promise<void> {
    if (this.#ws && this.#wsUrl === wsUrl && this.#wsReady) return Promise.resolve();
    if (this.#ws && (this.#wsUrl !== wsUrl || !this.#wsReady)) this.#closeWs();
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      this.#ws = ws;
      this.#wsUrl = wsUrl;
      ws.onopen = () => {
        this.#wsReady = true;
        resolve();
      };
      ws.onmessage = (m) => {
        let msg: any = null;
        try { msg = JSON.parse(String(m.data)); } catch { return; }
        if (!msg || typeof msg.id !== 'number') return;
        const entry = this.#pending.get(msg.id);
        if (!entry) return;
        this.#pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(new Error(msg.error.message));
        else if (msg.result?.exceptionDetails) entry.reject(new Error(msg.result.exceptionDetails.exception?.description ?? msg.result.exceptionDetails.text ?? 'injection exception'));
        else {
          this.lastError = undefined;
          entry.resolve(msg.result?.result?.value);
        }
      };
      const onDead = () => {
        if (this.#ws === ws) this.#closeWs();
      };
      ws.onclose = onDead;
      ws.onerror = () => {
        if (!this.#wsReady) reject(new Error('ws error'));
        onDead();
      };
      setTimeout(() => {
        if (!this.#wsReady && this.#ws === ws) {
          reject(new Error('ws connect timeout'));
          onDead();
        }
      }, 4000);
    });
  }

  #evaluatePersistent(expression: string): Promise<unknown> {
    const ws = this.#ws;
    if (!ws || !this.#wsReady) return Promise.reject(new Error('ws not ready'));
    const id = ++this.#msgId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.#pending.delete(id)) reject(new Error('cdp timeout'));
      }, 5000);
      this.#pending.set(id, { resolve, reject, timer });
      try {
        ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
      } catch (e) {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  async tick(): Promise<InjectorState> {
    if (this.#ticking) return this.state;
    this.#ticking = true;
    const generation = this.#generation;
    const stale = () => generation !== this.#generation;
    try {
      const target = await findWorkbenchTarget(this.#port);
      if (stale()) {
        this.#closeWs();
        return this.state;
      }
      if (!target?.webSocketDebuggerUrl) {
        this.state = 'detached';
        this.#closeWs();
        return this.state;
      }
      this.state = 'attached';
      try {
        const appState = await this.#getState();
        if (stale()) {
          this.#closeWs();
          return this.state;
        }
        const compact = compactHudState(appState);
        await this.#ensureWs(target.webSocketDebuggerUrl);
        if (stale()) {
          this.#closeWs();
          return this.state;
        }
        let result: unknown;
        try {
          result = await this.#evaluatePersistent(buildDeltaExpression(compact));
        } catch (e) {
          // stale socket: force one reconnect and retry the delta once
          this.#closeWs();
          await this.#ensureWs(target.webSocketDebuggerUrl);
          result = await this.#evaluatePersistent(buildDeltaExpression(compact));
        }
        if (stale()) {
          this.#closeWs();
          return this.state;
        }
        if (result === 'devinpp-need-install') {
          result = await this.#evaluatePersistent(buildExpression(compact));
          if (stale()) {
            this.#closeWs();
            return this.state;
          }
        }
        this.state = result === 'devinpp-hud-ok' || result === 'devinpp-hud-disabled' ? 'live' : 'stale';
      } catch (e) {
        if (stale()) {
          this.#closeWs();
          return this.state;
        }
        this.lastError = e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300);
        this.state = 'stale';
      }
      return this.state;
    } finally {
      this.#ticking = false;
    }
  }

  evaluate(wsUrl: string, expression: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const id = ++this.#msgId;
      const timer = setTimeout(() => { ws.close(); reject(new Error('cdp timeout')); }, 5000);
      ws.onopen = () => ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
      ws.onmessage = (m) => {
        const msg = JSON.parse(String(m.data));
        if (msg.id !== id) return;
        clearTimeout(timer);
        ws.close();
        if (msg.error) reject(new Error(msg.error.message));
        else if (msg.result?.exceptionDetails) reject(new Error(msg.result.exceptionDetails.exception?.description ?? msg.result.exceptionDetails.text ?? 'injection exception'));
        else {
          this.lastError = undefined;
          resolve(msg.result?.result?.value);
        }
      };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('ws error')); };
    });
  }
}
