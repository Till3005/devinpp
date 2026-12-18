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

export const HUD_PAYLOAD = `
(function hud(state) {
${RATE_LIMIT_NOTIFICATION_PARSER}
  const ID = 'devinpp-hud';
  if (state && state.features && state.features.hud === false) {
    const off = document.getElementById(ID);
    if (off) off.remove();
    const offStrip = document.getElementById('devinpp-status-strip');
    if (offStrip) offStrip.remove();
    const offPalette = document.querySelector('#devinpp-cmd-palette');
    if (offPalette) offPalette.remove();
    if (window.__devinppCmdPaletteHandler) {
      if (typeof window.removeEventListener === 'function') window.removeEventListener('keydown', window.__devinppCmdPaletteHandler, true);
      window.__devinppCmdPaletteHandler = null;
      window.__devinppCmdPaletteInstalled = false;
    }
    return 'devinpp-hud-disabled';
  }
  window.__devinppPasteFixState = state;
  window.__devinppCmdPaletteState = state;
  // ---- adaptive codex++-grade theme engine --------------------------------
  // detects devin desktop's real theme from body background luminance and
  // re-renders with matching neutral tokens; re-evaluated on every inject tick.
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
    const sidebarLight = !t.light ? '' : '[data-dpp-theme="light"] #devinpp-hud{color:rgba(24,24,26,0.82)!important;border-color:rgba(0,0,0,0.12)!important}'
      + '[data-dpp-theme="light"] #devinpp-hud *{color:rgba(24,24,26,0.72)!important;border-color:rgba(0,0,0,0.12)!important}'
      + '[data-dpp-theme="light"] #devinpp-hud div[style*="rgb(37,37,37)"],[data-dpp-theme="light"] #devinpp-hud div[style*="rgb(37, 37, 37)"]{background:rgba(0,0,0,0.045)!important}'
      + '[data-dpp-theme="light"] #devinpp-hud [style*="color: rgb(245, 59, 58)"]{color:#d92d20!important}'
      + '[data-dpp-theme="light"] #devinpp-hud [style*="color: rgb(217, 161, 60)"]{color:#b07d1e!important}'
      + '[data-dpp-theme="light"] #devinpp-hud [style*="color: rgb(0, 236, 126)"],[data-dpp-theme="light"] #devinpp-hud [style*="color: rgb(34, 197, 94)"]{color:#12a150!important}';
    el.textContent = '#devinpp-status-strip button:hover{background:' + t.hover + '!important;color:' + t.fg + '!important}'
      + '#devinpp-cmd-palette button[data-role=tab].on{background:' + t.primary + ';color:' + t.primaryFg + ';border-color:transparent}'
      + '#devinpp-cmd-palette input:focus{border-color:' + t.faint + '}'
      + '#devinpp-cmd-palette ::-webkit-scrollbar{width:8px}#devinpp-cmd-palette ::-webkit-scrollbar-thumb{background:' + t.inputBg + ';border-radius:99px}'
      + sidebarLight;
    return t;
  }
  window.__devinppTheme = dppTheme;
  if (!window.__devinppPasteFixInstalled) {
    window.__devinppPasteFixInstalled = true;
    document.addEventListener('paste', (event) => {
      const current = window.__devinppPasteFixState;
      if (!current || !current.features || current.features.pasteFix === false) return;
      if (event.clipboardData && ((event.clipboardData.files && event.clipboardData.files.length > 0) || Array.from(event.clipboardData.items || []).some((it) => it && it.kind === 'file'))) return;
      const text = event.clipboardData && event.clipboardData.getData('text/plain');
      if (typeof text !== 'string' || text.length === 0 || text.length > 20000) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      try { document.execCommand('insertText', false, text); } catch (e) {}
    }, true);
  }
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
    return { headers: { 'x-devinpp-token': String((state && state.localWriteToken) || '') } };
  }
  function localWriteInit(payload) {
    return {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-devinpp-token': String((state && state.localWriteToken) || '') },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    };
  }
  function queueNextPrompt(sessionId, prefill, onDone) {
    let text = typeof prefill === 'string' ? prefill.trim() : '';
    if (!text) text = String(prompt('输入要在当前回合结束后自动续跑的 prompt：') || '').trim();
    if (!text) return false;
    fetch('http://127.0.0.1:' + (state && state.port || 3426) + '/api/chain/add', localWriteInit({ sessionId, prompt: text }))
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || ('HTTP ' + response.status));
        if (typeof onDone === 'function') onDone(null, body);
      })
      .catch((error) => {
        if (typeof onDone === 'function') onDone(error);
        else alert('排队下轮失败：' + (error && error.message || error));
      });
    return true;
  }
  function completeCloudAction(port, payload) {
    return fetch('http://127.0.0.1:' + port + '/api/cloud-actions/complete', localWriteInit(payload)).catch(() => {});
  }
  function pollCloudActions(port, org) {
    if (cloud.actionsBusy) return;
    const token = getToken();
    if (!token || !org) return;
    cloud.actionsBusy = true;
    fetch('http://127.0.0.1:' + port + '/api/cloud-actions/pending', localReadInit())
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
  // ---- fetch scheduling --------------------------------------------------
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
    cloudFetch(org + '/automations', (d) => {
      cloud.automations = (Array.isArray(d) ? d : []).map((a) => ({
        id: a.automation_id,
        name: a.name,
        enabled: a.enabled,
        kind: a.kind || null,
        triggerTypes: (a.triggers || []).map((t) => t.event_type).filter(Boolean),
        maxAcuLimit: a.max_acu_limit ?? null,
        invocationLimit: a.invocation_limit ?? null,
        invocationLimitWindowSeconds: a.invocation_limit_window_seconds ?? null,
        maxConcurrentRuns: a.max_concurrent_runs ?? null,
        lastInvocationAt: a.last_invocation_at ?? null,
        lastInvocationSuccess: a.last_invocation_success ?? null,
        canTurnOff: a.can_turn_off === true,
      }));
    });
  }
  if (!cloud.actionPollAt || now - cloud.actionPollAt > 5000) {
    cloud.actionPollAt = now;
    pollCloudActions(state && state.port || 3426, org);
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
    fetch('http://127.0.0.1:' + (state && state.port || 3426) + '/api/cloud', localWriteInit(snapshot)).catch(() => {});
  }
  // ---- desktop rate-limit notification plane ---------------------------
  function scanDesktopRateLimitNotification() {
    const port = state && state.port || 3426;
    const nodes = document.querySelectorAll('.notifications-toasts .notification-toast, .notifications-center .notification-list-item, [role="alert"], [class*="toast"], [class*="notification"]');
    const seenText = new Set();
    for (const node of nodes) {
      const text = String(node.textContent || '').replace(/\\s+/g, ' ').trim();
      const visible = node.getClientRects && node.getClientRects().length > 0;
      if (!visible || !text || text.length > 1200 || seenText.has(text)) continue;
      seenText.add(text);
      const parsed = parseRateLimitNotificationText(text, now);
      if (!parsed || !parsed.resetAt) continue;
      const signature = parsed.resetAt + '|' + parsed.text;
      const cache = window.__devinppRateLimitNotice = window.__devinppRateLimitNotice || {};
      if (cache[signature] && now - cache[signature] < 60000) return;
      cache[signature] = now;
      for (const key of Object.keys(cache)) if (now - cache[key] > 3600000) delete cache[key];
      fetch('http://127.0.0.1:' + port + '/api/desktop-rate-limit', localWriteInit(parsed)).catch(() => {});
      return;
    }
  }
  scanDesktopRateLimitNotification();

  // ---- middleware UI contributions --------------------------------------
  const mwCache = window.__devinppMiddleware = window.__devinppMiddleware || { at: 0, data: null };
  if (!mwCache.at || now - mwCache.at > 30000) {
    mwCache.at = now;
    fetch('http://127.0.0.1:' + (state && state.port || 3426) + '/api/middleware', localReadInit())
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d) mwCache.data = d; })
      .catch(() => {});
  }
  const mwItems = [];
  for (const m of (((mwCache.data || {}).middleware) || [])) {
    if (!m.enabled || !m.ui) continue;
    for (const item of (m.ui.statusItems || [])) mwItems.push(item);
  }
  for (const item of (((mwCache.data || {}).uiStatusItems) || [])) mwItems.push(item);

  // ---- cloud burn attribution ---------------------------------------------
  const burnCache = window.__devinppCloudBurn = window.__devinppCloudBurn || { at: 0, triedAt: 0, data: null, busy: false };
  if (!Number.isFinite(burnCache.triedAt)) burnCache.triedAt = 0;
  if (!burnCache.busy && (!burnCache.at || now - burnCache.at > 300000) && now - burnCache.triedAt > 30000) {
    burnCache.busy = true;
    burnCache.triedAt = now;
    fetch('http://127.0.0.1:' + (state && state.port || 3426) + '/api/cloud-usage', localReadInit())
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d) { burnCache.data = d; burnCache.at = now; } })
      .catch(() => {})
      .finally(() => { burnCache.busy = false; });
  }
  const cloudBurn = burnCache.data || null;
  const burnByUuid = {};
  for (const burn of ((cloudBurn && cloudBurn.sessions) || [])) burnByUuid[burn.uuid] = burn;
  function fmtBurnAcu(n) {
    return Number(n).toFixed(2).replace(/\.00$/, '');
  }
  function burnSnapshotAge() {
    const minutes = cloudBurn && cloudBurn.snapshotAgeMinutes != null ? Number(cloudBurn.snapshotAgeMinutes) : Number.NaN;
    if (!Number.isFinite(minutes)) return '快照时间未知';
    if (minutes < 1) return '快照刚更新';
    if (minutes < 60) return '快照 ' + Math.round(minutes) + ' 分钟前';
    return '快照 ' + (minutes / 60).toFixed(1) + ' 小时前';
  }
  function fmtBurnHours(n) {
    if (!Number.isFinite(Number(n))) return '未知';
    if (n < 1) return (n === 0 ? 0 : Math.max(1, Math.round(n * 60))) + 'm';
    return Number(n).toFixed(1).replace(/\.0$/, '') + 'h';
  }
  function quotaBurnInfo() {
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
    const burn = burnByUuid[uuid];
    if (!burn) return '';
    if (burn.decreased) return '24h增量: 官方计数重置/修正，未推断';
    return '24h增量: +' + fmtBurnAcu(burn.deltaAcu) + ' ACU / 实观测 ' + burn.observedHours.toFixed(1) + 'h';
  }

  // ---- local model usage ---------------------------------------------------
  const usageCache = window.__devinppLocalUsage = window.__devinppLocalUsage || { at: 0, triedAt: 0, data: null, busy: false };
  if (!Number.isFinite(usageCache.triedAt)) usageCache.triedAt = 0;
  if (!usageCache.busy && (!usageCache.at || now - usageCache.at > 300000) && now - usageCache.triedAt > 30000) {
    usageCache.busy = true;
    usageCache.triedAt = now;
    fetch('http://127.0.0.1:' + (state && state.port || 3426) + '/api/usage', localReadInit())
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d) { usageCache.data = d; usageCache.at = now; } })
      .catch(() => {})
      .finally(() => { usageCache.busy = false; });
  }
  const usageRows = (((usageCache.data || {}).modelUsage24h) || []).filter((row) => row && Number(row.input || 0) + Number(row.cache || 0) > 0);
  const allUsageRows = (((usageCache.data || {}).modelUsage) || []).filter((row) => row && row.model !== 'unknown' && row.model !== 'unattributed' && Number(row.input || 0) + Number(row.cache || 0) > 0);
  const topUsage = usageRows[0] || null;
  function usageChipTitle() {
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
    if (allUsageRows[0]) {
      const row = allUsageRows[0];
      lines.push('历史累计最高: ' + row.label + ' · input+cache ' + fmtStatusNum(Number(row.input || 0) + Number(row.cache || 0)) + '；完整明细见控制台');
    }
    return lines.join('\\n');
  }

  // ---- mount --------------------------------------------------------------
  function findMount() {
    const aside = [...document.querySelectorAll('aside')].find((e) => (e.className || '').toString().includes('group/sidebar'));
    if (aside) {
      const footer = aside.lastElementChild;
      if (footer) return { el: footer, kind: 'sidebar-footer' };
      return { el: aside, kind: 'sidebar' };
    }
    const sb = [...document.querySelectorAll('div')].find((e) => (e.className || '').toString().includes('group/sidebar'));
    if (sb) return { el: sb, kind: 'sidebar' };
    const bar = document.querySelector('.part.statusbar .left-items-container') || document.querySelector('.part.statusbar');
    if (bar) return { el: bar, kind: 'statusbar' };
    return null;
  }
  let panel = document.getElementById(ID);
  const mount = findMount();
  if (!panel) {
    panel = document.createElement('div');
    panel.id = ID;
    if (mount) mount.el.appendChild(panel);
    else { panel.style.cssText = 'position:fixed;left:8px;bottom:28px;z-index:99999;'; document.body.appendChild(panel); }
  } else if (mount && mount.kind.startsWith('sidebar')) {
    const siblings = [...mount.el.children].filter((c) => c !== panel);
    const anchor = siblings[siblings.length - 1] || null;
    const misplaced = panel.parentElement !== mount.el || (anchor && (panel.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_PRECEDING));
    if (misplaced) { if (anchor) mount.el.insertBefore(panel, anchor); else mount.el.appendChild(panel); }
  }
  const inSidebar = mount && mount.kind.startsWith('sidebar') && panel.parentElement === mount.el;
  panel.style.cssText = inSidebar
    ? 'flex-shrink:0;border-top:1px solid rgba(255,255,255,0.04);padding:8px;font:13px/1.45 Inter,-apple-system,system-ui,sans-serif;color:rgba(255,255,255,0.9);user-select:none;max-height:42vh;overflow-y:auto;'
    : 'display:flex;align-items:center;height:22px;font:12px/22px Inter,-apple-system,system-ui,sans-serif;color:rgba(255,255,255,0.9);white-space:nowrap;';
  panel.textContent = '';
  function short(t, n) { return t.length > n ? t.slice(0, n - 1) + '…' : t; }
  function acuColor(acu, limit) {
    if (acu <= 0) return 'rgba(255,255,255,0.52)';
    if (limit && acu / limit > 0.8) return '#f53b3a';
    return '#d9a13c';
  }
  // Thin status strip is independent of the sidebar panel: this is the always-visible face.
  const hudQueue = (state && state.queue) || [];
  const hudDispatching = (state && state.dispatching) || [];
  function rescueInfo(id) {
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

  function renderStatusStrip() {
    const topBar = document.body;
    const bar = topBar || document.querySelector('.part.banner') || document.querySelector('.part.statusbar .left-items-container') || document.querySelector('.part.statusbar');
    if (!bar) return;
    let strip = document.getElementById('devinpp-status-strip');
    if (!strip) {
      strip = document.createElement('span');
      strip.id = 'devinpp-status-strip';
    }
    if (strip.parentElement !== bar) bar.appendChild(strip);
    const T = installHudStyle();
    strip.setAttribute('data-devinpp-ext', 'status-strip');
    strip.style.cssText = 'display:flex;align-items:center;box-sizing:border-box;position:fixed;z-index:99998;height:34px;padding:0 8px 0 11px;gap:9px;border-radius:999px;border:1px solid ' + T.border + ';background:' + T.bg + ';backdrop-filter:blur(18px) saturate(165%);-webkit-backdrop-filter:blur(18px) saturate(165%);box-shadow:' + T.shadow + ';overflow:hidden;font:12px/18px Inter,-apple-system,system-ui,sans-serif;color:' + T.dim + ';white-space:nowrap;letter-spacing:-0.01em;font-variant-numeric:tabular-nums;transition:box-shadow .18s ease;';
    strip.textContent = '';
    const sidebarEl = [...document.querySelectorAll('div')].find((e) => String(e.className || '').includes('group/sidebar-content'));
    const sidebarRight = sidebarEl ? sidebarEl.getBoundingClientRect().right : 0;
    const stripLeft = Math.max(0, Math.round(sidebarRight)) + 12;
    strip.style.left = stripLeft + 'px';
    strip.style.top = '8px';
    strip.style.right = 'auto';
    strip.style.width = 'auto';
    strip.style.maxWidth = Math.max(240, Math.round(window.innerWidth - stripLeft - 18)) + 'px';
    let stripCollapsed = false;
    try { stripCollapsed = localStorage.getItem('devinpp:strip-collapsed') === '1'; } catch (e) {}
    const localsNow = (state && state.locals) || [];
    const ledgersNow = (state && state.sessions) || [];
    const ledgerMap = {};
    for (const ls of ledgersNow) ledgerMap[ls.id || ''] = ls;
    const canInterruptLocal = (l) => l && ((l.assessment && (l.assessment.status === 'working' || l.assessment.status === 'possibly_active')) || l.lockOwner === 'external' || l.watching);
    const prime = localsNow.find((l) => canInterruptLocal(l) && l.lockOwner === 'external') || localsNow.find((l) => l.assessment && (l.assessment.status === 'working' || l.assessment.status === 'possibly_active')) || localsNow.find((l) => l.assessment && l.assessment.status === 'needs_rescue') || localsNow.find((l) => l.watching) || localsNow[0] || null;
    const brand = document.createElement('span');
    brand.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;color:' + T.dim + ';flex-shrink:0;margin-right:-4px;';
    brand.appendChild(stripLogoMark(16));
    strip.appendChild(brand);
    function stripChip(text, dotColor, title) {
      const el = document.createElement('span');
      el.style.cssText = 'display:inline-flex;align-items:center;gap:5px;height:20px;padding:0;color:' + T.dim + ';font-size:11px;line-height:18px;flex-shrink:0;';
      if (dotColor) {
        const dot = document.createElement('span');
        dot.style.cssText = 'width:5px;height:5px;border-radius:50%;background:' + dotColor + ';flex-shrink:0;';
        el.appendChild(dot);
      }
      const tx = document.createElement('span');
      tx.textContent = text;
      el.appendChild(tx);
      if (title) el.title = title;
      return el;
    }
    function stripAction(label, title, onClick) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.title = title;
      btn.style.cssText = 'height:22px;padding:0 7px;border:1px solid ' + T.border + ';border-radius:999px;background:transparent;color:' + T.dim + ';font:11px/18px Inter,-apple-system,system-ui,sans-serif;cursor:pointer;flex-shrink:0;';
      btn.onmouseenter = () => { btn.style.background = T.hover; btn.style.color = T.fg; };
      btn.onmouseleave = () => { btn.style.background = 'transparent'; btn.style.color = T.dim; };
      btn.onclick = (event) => { event.stopPropagation(); onClick(); };
      return btn;
    }
    function stripLogoMark(size) {
      const ns2 = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns2, 'svg');
      svg.setAttribute('viewBox', '0 0 128 128');
      svg.setAttribute('width', String(size));
      svg.setAttribute('height', String(size));
      svg.setAttribute('aria-hidden', 'true');
      const mask = document.createElementNS(ns2, 'mask');
      const maskId = 'dpp-strip-mask';
      mask.setAttribute('id', maskId);
      const mrect = document.createElementNS(ns2, 'rect');
      mrect.setAttribute('width', '128'); mrect.setAttribute('height', '128'); mrect.setAttribute('fill', 'black');
      mask.appendChild(mrect);
      const hexes = ['M44 17 63.3 28V50L44 61 24.7 50V28Z', 'M44 67 63.3 78V100L44 111 24.7 100V78Z', 'M87.5 42 106.8 53V75L87.5 86 68.2 75V53Z'];
      for (const d of hexes) {
        const p = document.createElementNS(ns2, 'path');
        p.setAttribute('d', d); p.setAttribute('fill', 'white');
        mask.appendChild(p);
      }
      for (const c of [[70.5, 38.2, 10.5], [57.2, 62.2, 7.8], [70.5, 89.8, 10.5]]) {
        const cir = document.createElementNS(ns2, 'circle');
        cir.setAttribute('cx', String(c[0])); cir.setAttribute('cy', String(c[1])); cir.setAttribute('r', String(c[2])); cir.setAttribute('fill', 'black');
        mask.appendChild(cir);
      }
      for (const r of [[84.75, 55, 5.5, 18], [78.5, 61, 18, 5.5]]) {
        const rect = document.createElementNS(ns2, 'rect');
        rect.setAttribute('x', String(r[0])); rect.setAttribute('y', String(r[1])); rect.setAttribute('width', String(r[2])); rect.setAttribute('height', String(r[3])); rect.setAttribute('rx', '2.75'); rect.setAttribute('fill', 'black');
        mask.appendChild(rect);
      }
      svg.appendChild(mask);
      const group = document.createElementNS(ns2, 'g');
      group.setAttribute('fill', 'currentColor');
      group.setAttribute('mask', 'url(#' + maskId + ')');
      for (const d of hexes) {
        const p = document.createElementNS(ns2, 'path');
        p.setAttribute('d', d);
        group.appendChild(p);
      }
      svg.appendChild(group);
      return svg;
    }
    if (stripCollapsed) {
      const miniBrand = document.createElement('span');
      miniBrand.style.cssText = 'display:inline-flex;align-items:center;color:' + T.dim + ';flex-shrink:0;';
      miniBrand.appendChild(stripLogoMark(15));
      strip.appendChild(miniBrand);
      if (cloud.quota) {
        strip.appendChild(stripChip('周 ' + cloud.quota.weekly_percentage + '%', cloud.quota.weekly_percentage >= 80 ? '#d9a13c' : '#00ec7e', 'Devin++ 已折叠 · 周额度 ' + cloud.quota.weekly_percentage + '%'));
      } else {
        strip.appendChild(stripChip('Devin++', '#00ec7e', 'Devin++ 已折叠'));
      }
      const expandBtn = stripAction('›', '展开 Devin++ 状态条', () => {
        try { localStorage.setItem('devinpp:strip-collapsed', '0'); } catch (e) {}
        renderStatusStrip();
      });
      strip.appendChild(expandBtn);
      strip.title = 'Devin++ 已折叠 · 点击 › 展开';
      strip.onclick = () => {
        try { localStorage.setItem('devinpp:strip-collapsed', '0'); } catch (e) {}
        renderStatusStrip();
      };
      return;
    }
    if (prime) {
      const live = ledgerMap[prime.id] || {};
      const a = prime.assessment || {};
      const ctx = live.ctx && live.ctx.used != null ? ' · ctx ' + fmtStatusNum(live.ctx.used) + '/' + fmtStatusNum(live.ctx.size || prime.contextWindow || 262000) : '';
      const perf = [];
      if (live.turn && live.turn.tps != null) perf.push('TPS ' + fmtStatusNum(Math.round(live.turn.tps)));
      if (live.usage && live.usage.input > 0) perf.push('cache ' + Math.round((live.usage.cache / live.usage.input) * 100) + '%');
      const waiting = a.status === 'waiting_question' || a.status === 'waiting_permission';
      const working = a.status === 'working';
      const statusText = a.status === 'waiting_question' ? '等你回答' : a.status === 'waiting_permission' ? '等你授权' : working ? (prime.liveHook && prime.liveHook.toolName ? '运行·' + prime.liveHook.toolName : '运行中') : (a.label || '空闲');
      const dotColor = waiting || a.status === 'needs_rescue' || a.status === 'at_risk' ? '#d9a13c' : working ? '#00ec7e' : a.status === 'possibly_active' ? 'rgba(255,255,255,0.52)' : 'rgba(255,255,255,0.28)';
      strip.appendChild(stripChip(statusText + ctx + (perf.length ? ' · ' + perf.join(' · ') : '') + ' · ' + (prime.model || 'model?'), dotColor));
      if (prime.repoName) strip.appendChild(stripChip(String(prime.repoName) + (prime.gitBranch ? '@' + String(prime.gitBranch) : ''), null, prime.working_directory || prime.repoRoot || 'local repository'));
      const primeRescue = rescueInfo(prime.id);
      if (primeRescue) strip.appendChild(stripChip(primeRescue.label, primeRescue.color, primeRescue.title));
      if (prime.burn && prime.burn.level !== 'none') strip.appendChild(stripChip(prime.burn.label + ' ' + fmtStatusNum(prime.burnWindow && prime.burnWindow.totalTokens || 0), prime.burn.level === 'critical' ? '#f53b3a' : '#d9a13c', (prime.burn.reasons || []).join('\\n')));
      strip.title = (prime.title || prime.id) + '\\n' + ((a.evidence || []).join('\\n')) + '\\n点击打开 Devin++ 控制台';
      const port = state && state.port || 3426;
      if (!prime.watching) {
        strip.appendChild(stripAction('观察', '让 Devin++ 观察这个 session，记录用量并在上下文危险时自动压缩', () => {
          if (!confirm('让 Devin++ watch ' + prime.id + '？这会接管本地 ACP 观察，不会发送新 prompt。')) return;
          fetch('http://127.0.0.1:' + port + '/api/watch?session=' + encodeURIComponent(prime.id), localWriteInit())
            .then((r) => { if (!r.ok) throw new Error('watch failed'); })
            .catch((e) => alert('watch 失败：' + (e && e.message || e)));
        }));
      }
      const primeActiveForQueue = working || a.status === 'possibly_active' || prime.watching || prime.lockOwner === 'external';
      if (primeActiveForQueue) {
        strip.appendChild(stripAction('排队下轮', 'Desktop 正在占用输入时，把下一条 prompt 排入 FIFO chain；当前回合结束后自动续跑', () => {
          queueNextPrompt(prime.id);
        }));
      }
      if (canInterruptLocal(prime)) {
        strip.appendChild(stripAction('停止本轮', '发送官方 session/cancel，尽量停止当前生成；已消耗 token 不会退回', () => {
          if (!confirm('发送 session/cancel 给 ' + prime.id + '？已消耗 token 不会退回。')) return;
          fetch('http://127.0.0.1:' + port + '/api/interrupt', localWriteInit({ sessionId: prime.id, reason: 'desktop-hud' }))
            .then(async (r) => { if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'interrupt failed'); })
            .catch((e) => alert('停止失败：' + (e && e.message || e)));
        }));
      }
      if (a.status === 'needs_rescue') {
        strip.appendChild(stripAction('排队救援', '把恢复 prompt 放进持久队列；不会立刻额外发送，daemon 到安全时间后统一处理', () => {
          if (!confirm('把 ' + prime.id + ' 加入救援队列？daemon 会在安全时间发送恢复 prompt；这不是无损 turn 内 steering。')) return;
          fetch('http://127.0.0.1:' + port + '/api/queue', localWriteInit({ sessionId: prime.id }))
            .then((r) => { if (!r.ok) throw new Error('queue failed'); window.open('http://127.0.0.1:' + port + '/', '_blank'); })
            .catch((e) => alert('排队救援失败：' + (e && e.message || e)));
        }));
      }
      strip.appendChild(stripAction('详情', '打开 Devin++ 控制台查看 session 明细和用量归因', () => {
        window.open('http://127.0.0.1:' + port + '/#session-' + encodeURIComponent(prime.id), '_blank');
      }));
      if (topUsage) {
        const total = Number(topUsage.input || 0) + Number(topUsage.cache || 0);
        strip.appendChild(stripChip('24h ' + short(topUsage.label || topUsage.model, 8) + ' ' + fmtStatusNum(total), topUsage.free === false || topUsage.model === 'unknown' || topUsage.model === 'unattributed' ? '#d9a13c' : null, usageChipTitle()));
      } else if (allUsageRows.length) {
        strip.appendChild(stripChip('24h 本地 0', null, zeroUsageChipTitle()));
      }
    } else {
      const empty = document.createElement('span');
      empty.textContent = '本地无 session';
      strip.appendChild(empty);
      strip.title = '点击打开 Devin++ 控制台';
    }
    const diagnostics = (state && state.diagnosticsSummary) || null;
    const openDiagnostics = () => window.open('http://127.0.0.1:' + (state && state.port || 3426) + '/?tab=boost&sub=diagnostics', '_blank');
    if (diagnostics && Number(diagnostics.alertCount) > 0) {
      const totalGb = (Number(diagnostics.totalRssBytes || 0) / (1024 * 1024 * 1024)).toFixed(1);
      const critical = diagnostics.topAlert && diagnostics.topAlert.severity === 'critical';
      const ram = stripChip('⚠ RAM ' + totalGb + 'GB · ' + Number(diagnostics.alertCount), critical ? '#f53b3a' : '#d9a13c', String((diagnostics.topAlert && diagnostics.topAlert.title) || 'process alert') + '\\n' + String((diagnostics.topAlert && diagnostics.topAlert.detail) || ''));
      ram.style.cursor = 'pointer';
      ram.onclick = (event) => { event.stopPropagation(); openDiagnostics(); };
      strip.appendChild(ram);
    } else if (diagnostics && Number(diagnostics.acpRssBytes || 0) >= 256 * 1024 * 1024) {
      const mb = Math.round(Number(diagnostics.acpRssBytes || 0) / (1024 * 1024));
      const title = 'ACP ' + mb + 'MB\\nRenderer ' + Math.round(Number(diagnostics.rendererRssBytes || 0) / (1024 * 1024)) + 'MB\\nTotal ' + (Number(diagnostics.totalRssBytes || 0) / (1024 * 1024 * 1024)).toFixed(2) + 'GB across ' + Number(diagnostics.processCount || 0) + ' processes';
      const acp = stripChip('ACP ' + mb + 'MB', null, title);
      acp.style.cursor = 'pointer';
      acp.onclick = (event) => { event.stopPropagation(); openDiagnostics(); };
      strip.appendChild(acp);
    }
    const pendingHud = ((state && state.pendingInteractions) || []);
    const waitingQuestionCount = localsNow.filter((l) => l.assessment && l.assessment.status === 'waiting_question').length;
    const waitingPermissionCount = localsNow.filter((l) => l.assessment && l.assessment.status === 'waiting_permission').length;
    if (pendingHud.length || waitingQuestionCount || waitingPermissionCount) {
      const chip = stripChip((pendingHud.length || waitingQuestionCount + waitingPermissionCount) + ' 条待交互', '#d9a13c', '等你回答 ' + waitingQuestionCount + ' · 等你授权 ' + waitingPermissionCount + '\\n点击打开 Devin++ 控制台处理');
      chip.style.cursor = 'pointer';
      chip.onclick = (event) => { event.stopPropagation(); window.open('http://127.0.0.1:' + (state && state.port || 3426) + '/', '_blank'); };
      strip.appendChild(chip);
    }
    if (cloud.quota) {
      const quotaBurn = quotaBurnInfo();
      const pctNow = Number(cloud.quota.weekly_percentage) || 0;
      const q = stripChip('周 ' + pctNow + '%' + (quotaBurn ? quotaBurn.label : ''), pctNow >= 80 ? '#d9a13c' : null, quotaBurn ? quotaBurn.title : '官方周额度');
      const qbar = document.createElement('span');
      qbar.style.cssText = 'display:inline-block;width:34px;height:4px;border-radius:99px;background:' + T.inputBg + ';overflow:hidden;margin-left:2px;flex-shrink:0;';
      const qfill = document.createElement('span');
      qfill.style.cssText = 'display:block;height:100%;border-radius:99px;width:' + Math.min(100, pctNow) + '%;background:' + (pctNow >= 85 ? '#f53b3a' : pctNow >= 65 ? '#d9a13c' : '#00ec7e') + ';';
      qbar.appendChild(qfill);
      q.appendChild(qbar);
      strip.appendChild(q);
    }
    if (cloudBurn && cloudBurn.totalDeltaAcu > 0) {
      const stale = cloudBurn.snapshotStale === true;
      strip.appendChild(stripChip('24h +' + fmtBurnAcu(cloudBurn.totalDeltaAcu), stale ? '#8a8f98' : '#d9a13c', '可见 cloud session 官方 ACU 增量\\n实观测 ' + cloudBurn.observedHours.toFixed(1) + 'h · ' + burnSnapshotAge() + (stale ? '（已过期）' : '') + '\\n未覆盖隐藏/未曝光 session'));
    }
    const probe = (state && state.probe) || null;
    if (probe && probe.state) {
      const probeStale = probe.freshness === 'stale';
      let probeText = probe.state === 'limited' ? '限流中' : probe.state === 'available' ? '探测可用' : '探针异常';
      if (probeStale) probeText = probe.state === 'limited' ? '限流待重测' : probe.state === 'available' ? '探测需重测' : '探针需重测';
      if (!probeStale && probe.state === 'limited') {
        const resetMs = Date.parse(probe.resetAt || probe.nextProbeAt || '');
        if (Number.isFinite(resetMs) && resetMs > now) {
          const totalSec = Math.max(0, Math.round((resetMs - now) / 1000));
          const mm = Math.floor(totalSec / 60);
          const ss = String(totalSec % 60).padStart(2, '0');
          probeText += ' · ' + mm + ':' + ss;
        }
      }
      const probeColor = probeStale || probe.state === 'limited' || probe.state === 'error' ? '#d9a13c' : null;
      const probeTitle = (probe.error || (probe.at ? '最近探测 ' + probe.at : 'rate-limit probe')) + (probe.policy && probe.policy.model ? '\\nprobe 配置回读: ' + probe.policy.model + '/' + (probe.policy.speed || 'unknown') : '') + (probe.probesInSession ? '\\nprobe session 已探测 ' + probe.probesInSession + ' 次' : '');
      strip.appendChild(stripChip(probeText, probeColor, probeTitle));
    }
    const ped = (state && state.ped) || {};
    const openConsolePage = (suffix) => {
      window.open('http://127.0.0.1:' + (state && state.port || 3426) + '/' + (suffix || ''), '_blank');
    };
    if (Number(ped.doomLoopSessions) > 0) {
      const doom = stripChip('⚠ 循环 ' + Number(ped.doomLoopSessions), '#f53b3a', 'PED doom-loop detection is active in ' + Number(ped.doomLoopSessions) + ' session(s). Click to open Mission Control.');
      doom.style.cursor = 'pointer';
      doom.onclick = (event) => { event.stopPropagation(); openConsolePage(''); };
      strip.appendChild(doom);
    }
    if (Number(ped.shieldBlocks) > 0) {
      const shield = stripChip('盾 ' + Number(ped.shieldBlocks), '#d9a13c', 'Safety Shield mode: ' + String(ped.shieldMode || 'protect') + '\\nBlocked actions recorded: ' + Number(ped.shieldBlocks));
      shield.style.cursor = 'pointer';
      shield.onclick = (event) => { event.stopPropagation(); openConsolePage(''); };
      strip.appendChild(shield);
    }
    if (Number(ped.activeGateCount) > 0) {
      const gate = stripChip('门禁 ' + Number(ped.activeGateCount), '#d9a13c', 'Active Devin++ finish gates: ' + Number(ped.activeGateCount));
      gate.style.cursor = 'pointer';
      gate.onclick = (event) => { event.stopPropagation(); openConsolePage(''); };
      strip.appendChild(gate);
    }
    if (Number(ped.cacheWarmthSec) > 0 && Number(ped.cacheWarmthSec) <= 300) {
      const warmSec = Math.max(0, Math.round(Number(ped.cacheWarmthSec)));
      const warmText = '缓存 ' + Math.floor(warmSec / 60) + 'm' + (warmSec % 60) + 's';
      strip.appendChild(stripChip(warmText, '#00ec7e', 'Prompt cache is probably still warm' + (ped.cacheWarmthSessionId ? '\\nsession: ' + ped.cacheWarmthSessionId : '')));
    }
    if (Number(ped.fleetRunning) > 0) {
      const fleet = stripChip('Fleet ' + Number(ped.fleetRunning), '#00ec7e', 'Devin++ isolated worktree fleet runs active. Click to open Boost/Fleet.');
      fleet.style.cursor = 'pointer';
      fleet.onclick = (event) => { event.stopPropagation(); openConsolePage('?tab=boost'); };
      strip.appendChild(fleet);
    }
    strip.appendChild(stripAction('CLI 增强', '打开增强面板 · CLI 增强（压缩阈值 / MCP / daemon / 沙箱）', () => openCommandPalette('cli')));
    strip.appendChild(stripAction('模板', '打开增强面板 · 提示词模板（/pp: 一键展开到输入框）', () => openCommandPalette('prompts')));
    const cmdButton = stripAction('⌘⇧K', 'Devin++ 增强面板 (⌘⇧K)', () => toggleCommandPalette());
    cmdButton.id = 'devinpp-cmd-btn';
    cmdButton.style.fontWeight = '600';
    strip.appendChild(cmdButton);
    const collapseBtn = stripAction('‹', '折叠 Devin++ 状态条（可随时再展开）', () => {
      try { localStorage.setItem('devinpp:strip-collapsed', '1'); } catch (e) {}
      renderStatusStrip();
    });
    collapseBtn.style.border = '0';
    strip.appendChild(collapseBtn);
    for (const item of mwItems.slice(0, 4)) {
      const el = stripChip(item.text, null, item.title || 'middleware status item');
      strip.appendChild(el);
    }
    strip.onclick = () => { window.open('http://127.0.0.1:' + (state && state.port || 3426) + '/', '_blank'); };
  }
  const CMD_PALETTE_SELECTOR = '#devinpp-cmd-palette';
  function commandPort() {
    return (window.__devinppCmdPaletteState && window.__devinppCmdPaletteState.port) || (state && state.port) || 3426;
  }
  function commandFeedback(text, color) {
    const palette = document.querySelector(CMD_PALETTE_SELECTOR);
    const statusEl = palette ? palette.querySelector('[data-role="status"]') : null;
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.style.color = color || 'rgba(255,255,255,0.52)';
  }
  function postPaletteCommand(path, payload, label) {
    commandFeedback(label + ' 触发中…', '#d9a13c');
    fetch('http://127.0.0.1:' + commandPort() + path, localWriteInit(payload))
      .then(async (response) => {
        const text = await response.text();
        if (!response.ok) throw new Error(text.slice(0, 180) || ('HTTP ' + response.status));
        commandFeedback(label + ' 已触发', '#00ec7e');
      })
      .catch((error) => {
        commandFeedback(label + ' 失败: ' + String(error && error.message || error).slice(0, 180), '#f53b3a');
      });
  }
  function ensureCommandPalette() {
    let palette = document.querySelector(CMD_PALETTE_SELECTOR);
    if (palette) return palette;
    palette = document.createElement('div');
    palette.id = 'devinpp-cmd-palette';
    palette.setAttribute('role', 'dialog');
    palette.setAttribute('aria-label', 'Devin++ quick commands');
    palette.setAttribute('data-devinpp-ext', 'super-panel');
    const t0 = dppTheme();
    palette.style.cssText = 'display:none;position:fixed;top:72px;left:50%;transform:translateX(-50%);width:min(640px,92vw);max-height:76vh;z-index:100000;box-sizing:border-box;padding:12px;border:1px solid ' + t0.border + ';border-radius:16px;background:' + t0.surface + ';backdrop-filter:blur(22px) saturate(165%);-webkit-backdrop-filter:blur(22px) saturate(165%);box-shadow:' + t0.shadow + ';color:' + t0.fg + ';font:13px/1.45 Inter,-apple-system,system-ui,sans-serif;flex-direction:column;gap:9px;';
    const tabs = document.createElement('div');
    tabs.setAttribute('data-role', 'tabs');
    tabs.style.cssText = 'display:flex;gap:4px;padding:2px;border-radius:10px;background:' + t0.inputBg + ';';
    const tabDefs = [['actions', '快捷动作'], ['cli', 'CLI 增强'], ['prompts', '提示词模板'], ['tasks', '任务看板']];
    for (const [tabId, tabLabel] of tabDefs) {
      const tabBtn = document.createElement('button');
      tabBtn.type = 'button';
      tabBtn.setAttribute('data-role', 'tab');
      tabBtn.setAttribute('data-tab', tabId);
      tabBtn.textContent = tabLabel;
      tabBtn.style.cssText = 'flex:1;height:26px;border:1px solid transparent;border-radius:8px;background:transparent;color:' + t0.dim + ';font:12px/1 Inter,-apple-system,system-ui,sans-serif;cursor:pointer;';
      tabBtn.onclick = (event) => {
        event.stopPropagation();
        window.__devinppPaletteTab = tabId;
        renderCommandPalette();
      };
      tabs.appendChild(tabBtn);
    }
    palette.appendChild(tabs);
    const input = document.createElement('input');
    input.type = 'search';
    input.placeholder = '过滤命令或 session…  (⌘⇧K / Ctrl+Shift+K, Escape 关闭)';
    input.setAttribute('data-role', 'filter');
    input.style.cssText = 'width:100%;box-sizing:border-box;height:34px;padding:0 10px;border:1px solid ' + t0.inputBorder + ';border-radius:9px;outline:none;background:' + t0.inputBg + ';color:' + t0.fg + ';font:13px/34px Inter,-apple-system,system-ui,sans-serif;';
    input.addEventListener('input', () => renderCommandPalette());
    const list = document.createElement('div');
    list.setAttribute('data-role', 'list');
    list.style.cssText = 'overflow-y:auto;min-height:80px;display:flex;flex-direction:column;gap:4px;';
    const status = document.createElement('div');
    status.setAttribute('data-role', 'status');
    status.style.cssText = 'min-height:16px;font-size:11px;color:' + t0.dim + ';white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
    palette.appendChild(input);
    palette.appendChild(list);
    palette.appendChild(status);
    document.body.appendChild(palette);
    return palette;
  }
  function commandPaletteOpen() {
    const palette = document.querySelector(CMD_PALETTE_SELECTOR);
    return Boolean(palette && palette.style.display !== 'none');
  }
  function openCommandPalette(tab) {
    const palette = ensureCommandPalette();
    if (tab) window.__devinppPaletteTab = tab;
    palette.style.display = 'flex';
    renderCommandPalette();
    const input = palette.querySelector('[data-role="filter"]');
    if (input) setTimeout(() => { input.focus(); input.select(); }, 0);
  }
  function closeCommandPalette() {
    const palette = document.querySelector(CMD_PALETTE_SELECTOR);
    if (palette) palette.style.display = 'none';
  }
  function toggleCommandPalette() {
    if (commandPaletteOpen()) closeCommandPalette();
    else openCommandPalette();
  }
  function installCommandPaletteHotkey() {
    if (window.__devinppCmdPaletteInstalled) return;
    window.__devinppCmdPaletteInstalled = true;
    window.__devinppCmdPaletteHandler = (event) => {
      const key = String(event.key || '').toLowerCase();
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && key === 'k') {
        event.preventDefault();
        event.stopPropagation();
        toggleCommandPalette();
      } else if (key === 'escape' && commandPaletteOpen()) {
        event.preventDefault();
        closeCommandPalette();
      }
    };
    if (typeof window.addEventListener === 'function') window.addEventListener('keydown', window.__devinppCmdPaletteHandler, true);
  }
  function paletteRow(title, detail, onClick, accent) {
    const t = dppTheme();
    const row = document.createElement('button');
    row.type = 'button';
    row.style.cssText = 'display:flex;align-items:center;gap:9px;width:100%;box-sizing:border-box;padding:8px 9px;border:0;border-radius:9px;background:transparent;color:' + t.fg + ';font:12px/1.35 Inter,-apple-system,system-ui,sans-serif;text-align:left;cursor:pointer;';
    row.onmouseenter = () => { row.style.background = t.hover; };
    row.onmouseleave = () => { row.style.background = 'transparent'; };
    const dot = document.createElement('span');
    dot.style.cssText = 'width:6px;height:6px;border-radius:50%;flex-shrink:0;background:' + (accent || t.faint) + ';';
    const body = document.createElement('span');
    body.style.cssText = 'flex:1;min-width:0;display:flex;flex-direction:column;gap:1px;';
    const titleEl = document.createElement('span');
    titleEl.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:550;';
    titleEl.textContent = title;
    const detailEl = document.createElement('span');
    detailEl.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:' + t.dim + ';font-size:11px;';
    detailEl.textContent = detail || '';
    body.appendChild(titleEl);
    body.appendChild(detailEl);
    row.appendChild(dot);
    row.appendChild(body);
    row.onclick = (event) => { event.stopPropagation(); onClick(); };
    return row;
  }
  function paletteSection(text) {
    const t = dppTheme();
    const el = document.createElement('div');
    el.style.cssText = 'padding:7px 8px 2px;font-size:10px;letter-spacing:0.08em;color:' + t.faint + ';font-weight:650;';
    el.textContent = text;
    return el;
  }
  // ---- super-panel data plane: cli-bridge / prompts / tasks ----------------
  function paletteData() {
    window.__devinppPaletteData = window.__devinppPaletteData || { cli: null, cliAt: 0, prompts: null, promptsAt: 0, tasks: null, tasksAt: 0 };
    return window.__devinppPaletteData;
  }
  function paletteFetch(key, path, apply) {
    const data = paletteData();
    if (data[key] && Date.now() - data[key + 'At'] < 8000) { apply(data[key]); return; }
    fetch('http://127.0.0.1:' + commandPort() + path, localReadInit())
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
    fetch('http://127.0.0.1:' + commandPort() + path, localWriteInit(payload))
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error || ('HTTP ' + r.status));
        commandFeedback(label + ' 完成', '#00ec7e');
        const data = paletteData();
        if (refreshKey) { data[refreshKey] = null; data[refreshKey + 'At'] = 0; }
        if (commandPaletteOpen()) renderCommandPalette();
      })
      .catch((e) => commandFeedback(label + ' 失败: ' + String(e && e.message || e).slice(0, 160), '#f53b3a'));
  }
  function findComposer() {
    const editors = [...document.querySelectorAll('textarea, [contenteditable="true"]')];
    return editors.find((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 80 && r.height > 20 && r.bottom > 0 && r.top < window.innerHeight;
    }) || null;
  }
  function readComposerText(el) {
    if (!el) return '';
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return String(el.value || '');
    return String(el.textContent || '');
  }
  function writeComposerText(el, text) {
    if (!el) return false;
    el.focus();
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    el.textContent = '';
    try { document.execCommand('insertText', false, text); } catch (e) { el.textContent = text; }
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    return true;
  }
  function insertIntoComposer(text) {
    const composer = findComposer();
    if (!composer) {
      commandFeedback('未找到输入框 · 模板已复制到剪贴板', '#d9a13c');
      try { navigator.clipboard.writeText(text); } catch (e) {}
      return false;
    }
    const ok = writeComposerText(composer, text);
    commandFeedback(ok ? '已填入输入框 · 检查后可发送' : '填入失败', ok ? '#00ec7e' : '#f53b3a');
    return ok;
  }
  function expandPresetAndInsert(slug, argsText) {
    commandFeedback('展开模板 /pp:' + slug + ' …', '#d9a13c');
    fetch('http://127.0.0.1:' + commandPort() + '/api/prompts/expand', localWriteInit({ preset: slug, args: argsText }))
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok || !body.ok) throw new Error(body.error || (body.missing ? '缺少命名参数: ' + body.missing.join(', ') : 'expand failed'));
        insertIntoComposer(body.text);
      })
      .catch((e) => commandFeedback('模板展开失败: ' + String(e && e.message || e).slice(0, 140), '#f53b3a'));
  }
  function installComposerExpandHook() {
    if (window.__devinppComposerHookInstalled) return;
    if (typeof window.addEventListener !== 'function') return;
    window.__devinppComposerHookInstalled = true;
    window.addEventListener('keydown', (event) => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || String(event.key || '') !== 'Enter') return;
      const composer = findComposer();
      if (!composer) return;
      const text = readComposerText(composer);
      const m = /^\\/pp:([a-z0-9][a-z0-9-]{0,60})\\s*([\\s\\S]*)$/i.exec(text.trim());
      if (!m) return;
      event.preventDefault();
      event.stopPropagation();
      expandPresetAndInsert(m[1].toLowerCase(), m[2] || '');
    }, true);
  }
  installComposerExpandHook();
  function paletteMiniBtn(label, onClick, opts) {
    const t = dppTheme();
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    const primary = opts && opts.primary;
    btn.style.cssText = 'height:24px;padding:0 10px;border:1px solid ' + (primary ? 'transparent' : t.border) + ';border-radius:999px;background:' + (primary ? t.primary : 'transparent') + ';color:' + (primary ? t.primaryFg : t.dim) + ';font:11px/1 Inter,-apple-system,system-ui,sans-serif;cursor:pointer;flex-shrink:0;' + (primary ? 'font-weight:600;' : '');
    btn.onclick = (event) => { event.stopPropagation(); onClick(); };
    return btn;
  }
  function paletteCard(titleText) {
    const t = dppTheme();
    const card = document.createElement('div');
    card.style.cssText = 'border:1px solid ' + t.border + ';border-radius:11px;padding:9px 10px;display:flex;flex-direction:column;gap:6px;background:' + t.inputBg + ';';
    if (titleText) {
      const h = document.createElement('div');
      h.style.cssText = 'font-size:11px;font-weight:650;color:' + t.fg + ';letter-spacing:-0.01em;';
      h.textContent = titleText;
      card.appendChild(h);
    }
    return card;
  }
  function paletteNote(text) {
    const t = dppTheme();
    const el = document.createElement('div');
    el.style.cssText = 'font-size:11px;color:' + t.dim + ';line-height:1.5;white-space:pre-wrap;word-break:break-all;';
    el.textContent = text;
    return el;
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
  function renderPromptsTab(list, filter) {
    const t = dppTheme();
    const apply = (data) => {
      if (!commandPaletteOpen() || window.__devinppPaletteTab !== 'prompts') return;
      list.textContent = '';
      const presets = (data.presets || []).filter((p) => !filter || (p.slug + ' ' + p.title + ' ' + p.description).toLowerCase().indexOf(filter) >= 0);
      const head = paletteNote('在 Devin 输入框输入 /pp:<slug> <参数> 后按 ⌘⇧Enter 即可就地展开；或点击下方按钮直接填入。');
      head.style.padding = '2px 6px 6px';
      list.appendChild(head);
      for (const p of presets.slice(0, 12)) {
        const card = document.createElement('div');
        card.style.cssText = 'border:1px solid ' + t.border + ';border-radius:10px;padding:8px 10px;display:flex;flex-direction:column;gap:5px;';
        const top = document.createElement('div');
        top.style.cssText = 'display:flex;align-items:center;gap:7px;';
        const slug = document.createElement('span');
        slug.style.cssText = 'font-size:10px;padding:2px 6px;border-radius:99px;background:' + t.inputBg + ';color:' + t.dim + ';font-weight:600;flex-shrink:0;';
        slug.textContent = '/pp:' + p.slug;
        const title = document.createElement('span');
        title.style.cssText = 'flex:1;min-width:0;font-size:12px;font-weight:600;color:' + t.fg + ';overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        title.textContent = p.title;
        top.appendChild(slug); top.appendChild(title);
        card.appendChild(top);
        if (p.description) {
          const desc = paletteNote(p.description + ' · 参数: ' + (/\\$1/.test(p.body) ? '$1 $2…' : '$ARGUMENTS'));
          desc.style.fontSize = '10px';
          card.appendChild(desc);
        }
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:5px;align-items:center;';
        const argInput = document.createElement('input');
        argInput.type = 'text';
        argInput.placeholder = '输入模板参数，如文件名或问题描述…';
        argInput.style.cssText = 'flex:1;min-width:0;height:24px;padding:0 8px;border:1px solid ' + t.inputBorder + ';border-radius:7px;outline:none;background:' + t.inputBg + ';color:' + t.fg + ';font:11px/1 Inter,-apple-system,system-ui,sans-serif;';
        row.appendChild(argInput);
        row.appendChild(paletteMiniBtn('展开并填入输入框', () => expandPresetAndInsert(p.slug, argInput.value), { primary: true }));
        argInput.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') { ev.preventDefault(); expandPresetAndInsert(p.slug, argInput.value); }
          ev.stopPropagation();
        });
        card.appendChild(row);
        list.appendChild(card);
      }
      if (!presets.length) {
        const empty = paletteNote('没有匹配的模板');
        empty.style.padding = '16px';
        list.appendChild(empty);
      }
    };
    list.textContent = '';
    const loading = paletteNote('正在读取提示词模板…');
    loading.style.padding = '16px';
    list.appendChild(loading);
    paletteFetch('prompts', '/api/prompts', apply);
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
  function renderCommandPalette() {
    const palette = document.querySelector(CMD_PALETTE_SELECTOR);
    if (!palette) return;
    const list = palette.querySelector('[data-role="list"]');
    const input = palette.querySelector('[data-role="filter"]');
    if (!list) return;
    const t = installHudStyle();
    palette.style.borderColor = t.border;
    palette.style.background = t.surface;
    palette.style.color = t.fg;
    palette.style.boxShadow = t.shadow;
    const activeTab = window.__devinppPaletteTab || 'actions';
    for (const tabBtn of palette.querySelectorAll('[data-role="tab"]')) {
      const on = tabBtn.getAttribute('data-tab') === activeTab;
      tabBtn.classList.toggle('on', on);
      tabBtn.style.background = on ? t.primary : 'transparent';
      tabBtn.style.color = on ? t.primaryFg : t.dim;
    }
    if (activeTab === 'cli') {
      const f = String(input && input.value || '').trim().toLowerCase();
      renderCliBridgeTab(list, f);
      return;
    }
    if (activeTab === 'prompts') {
      const f = String(input && input.value || '').trim().toLowerCase();
      renderPromptsTab(list, f);
      return;
    }
    if (activeTab === 'tasks') {
      const f = String(input && input.value || '').trim().toLowerCase();
      renderTasksTab(list, f);
      return;
    }
    const current = window.__devinppCmdPaletteState || state || {};
    const filter = String(input && input.value || '').trim().toLowerCase();
    const port = current.port || 3426;
    const locals = Array.isArray(current.locals) ? current.locals : [];
    let selectedId = null;
    try { selectedId = localStorage.getItem('devinpp.hud.local.selected'); } catch (e) {}
    const interesting = locals.filter((l) => {
      const status = l && l.assessment && l.assessment.status;
      return status === 'working' || status === 'possibly_active' || status === 'waiting_question' || status === 'waiting_permission' || status === 'needs_rescue' || (l && l.liveHook && l.liveHook.doomLoop && l.liveHook.doomLoop.active);
    });
    const topLocal = locals.find((l) => l && l.id === selectedId) || interesting[0] || locals[0] || null;
    const workspace = topLocal ? String(topLocal.working_directory || topLocal.cwd || '') : '';
    const matches = (parts) => !filter || parts.join(' ').toLowerCase().indexOf(filter) >= 0;
    const openPage = (suffix) => {
      window.open('http://127.0.0.1:' + port + '/' + (suffix || ''), '_blank');
      closeCommandPalette();
    };
    const actions = [
      { title: 'Open Mission Control', detail: 'Devin++ console home', keywords: 'mission control console home', run: () => openPage('') },
      { title: 'Open Boost / Fleet / Hygiene', detail: 'parallel fleet, boost controls, storage hygiene', keywords: 'boost fleet hygiene storage worktree arena', run: () => openPage('?tab=boost') },
      { title: 'Open Global Search', detail: 'search local session history', keywords: 'search global transcript fts', run: () => openPage('?tab=search') },
      {
        title: 'Trigger Independent Diff Review',
        detail: workspace ? 'workspace: ' + workspace : 'no local workspace available',
        keywords: 'review independent diff code review workspace ' + workspace,
        run: () => {
          if (!workspace) { commandFeedback('没有可用本地 workspace，无法触发 review', '#f53b3a'); return; }
          postPaletteCommand('/api/review', { cwd: workspace, kind: 'review', sourceSessionId: topLocal && topLocal.id || null }, 'Independent Diff Review');
        },
      },
      {
        title: 'Trigger Fresh Handoff Brief',
        detail: topLocal ? 'session: ' + (topLocal.title || topLocal.id) : 'no local session available',
        keywords: 'fresh handoff brief continue session ' + (topLocal ? topLocal.id : ''),
        run: () => {
          if (!topLocal || !topLocal.id) { commandFeedback('没有可用本地 session，无法触发 handoff', '#f53b3a'); return; }
          postPaletteCommand('/api/session/handoff', { sessionId: topLocal.id }, 'Fresh Handoff Brief');
        },
      },
      {
        title: 'Queue Next Prompt for Active Session (#62)',
        detail: topLocal ? 'FIFO chain: ' + (topLocal.title || topLocal.id) : 'no local session available',
        keywords: 'queue next prompt chain active session steer mid-turn ' + (topLocal ? topLocal.id : ''),
        run: () => {
          if (!topLocal || !topLocal.id) { commandFeedback('没有可用本地 session，无法排队', '#f53b3a'); return; }
          const text = String(prompt('输入要在当前回合结束后自动续跑的 prompt：') || '').trim();
          if (!text) return;
          postPaletteCommand('/api/chain/add', { sessionId: topLocal.id, prompt: text }, 'Queue Next Prompt');
        },
      },
      { title: '打开 Devin++ 完整控制台', detail: 'Mission Control 主界面', keywords: 'console mission control home 控制台', run: () => openPage('') },
      { title: '打开配置体检', detail: 'doctor checks & one-click fixes', keywords: 'doctor config 体检 修复', run: () => openPage('?tab=settings&sub=doctor') },
      { title: '费用保护 · 仅提醒', detail: '超支时通知你，不自动干预', keywords: 'cost policy 费用 省钱 额度', run: () => postPaletteCommand('/api/policy', { mode: 'warn', requireStandardSpeed: false }, '费用保护 仅提醒') },
      { title: '费用保护 · 温和省钱', detail: '优先免费/缓存友好模型', keywords: 'cost policy 费用 省钱 额度', run: () => postPaletteCommand('/api/policy', { mode: 'enforce', requireStandardSpeed: false }, '费用保护 温和省钱') },
      { title: '费用保护 · 严格免费', detail: '严格免费模型 + 标准速度', keywords: 'cost policy 费用 省钱 额度 严格', run: () => postPaletteCommand('/api/policy', { mode: 'enforce', requireStandardSpeed: true }, '费用保护 严格免费') },
      { title: '检测限流状态', detail: 'probe current rate-limit truth', keywords: 'rate limit probe 限流 检测', run: () => postPaletteCommand('/api/probe', {}, '限流探测') },
      { title: 'Open Desktop Diagnostics (#25 / #34)', detail: 'process RAM watchdog, skills health, logs, credential audit', keywords: 'diagnostics desktop ram acp renderer skills logs secrets', run: () => openPage('?tab=boost&sub=diagnostics') },
    ].filter((action) => matches([action.title, action.detail, action.keywords]));
    list.textContent = '';
    if (actions.length) {
      list.appendChild(paletteSection('QUICK ACTIONS'));
      for (const action of actions) list.appendChild(paletteRow(action.title, action.detail, action.run, '#00ec7e'));
    }
    const sessionRows = interesting.filter((l) => matches([
      l.id || '',
      l.title || '',
      l.assessment && l.assessment.label || '',
      l.liveHook && l.liveHook.toolName || '',
      l.liveHook && l.liveHook.toolSummary || '',
      l.repoName || '',
      l.gitBranch || '',
    ])).slice(0, 8);
    if (sessionRows.length) {
      list.appendChild(paletteSection('ACTIVE / WAITING LOCAL SESSIONS'));
      for (const l of sessionRows) {
        const assessment = l.assessment || {};
        const liveHook = l.liveHook || {};
        const doom = liveHook.doomLoop && liveHook.doomLoop.active;
        const ctxPct = l.contextWindow && l.tokens ? Math.min(999, Math.round((l.tokens / l.contextWindow) * 100)) : null;
        const stateText = assessment.label || assessment.status || 'unknown';
        const hookStateText = liveHook.state ? 'hook ' + liveHook.state : '';
        const toolText = [liveHook.toolName, liveHook.toolSummary].filter(Boolean).join(' · ');
        const repoText = l.repoName ? String(l.repoName) + (l.gitBranch ? '@' + String(l.gitBranch) : '') : '';
        const detail = stateText + (repoText ? ' · ' + repoText : '') + (l.unread === true ? ' · 未读' : '') + (hookStateText ? ' · ' + hookStateText : '') + (toolText ? ' · ' + toolText : '') + (ctxPct != null ? ' · ctx ' + ctxPct + '%' : '') + (doom ? ' · doom-loop' : '');
        list.appendChild(paletteRow(l.title || l.id, detail, () => {
          const anchor = document.querySelector('a[href*="' + l.id + '"]');
          if (anchor) anchor.click();
          else window.open('http://127.0.0.1:' + port + '/#session-' + encodeURIComponent(l.id), '_blank');
          closeCommandPalette();
        }, doom ? '#f53b3a' : l.unread === true || assessment.status === 'waiting_question' || assessment.status === 'waiting_permission' || assessment.status === 'needs_rescue' ? '#d9a13c' : '#00ec7e'));
      }
    }
    if (!actions.length && !sessionRows.length) {
      const empty = document.createElement('div');
      empty.style.cssText = 'padding:18px;text-align:center;color:rgba(255,255,255,0.4);font-size:12px;';
      empty.textContent = '没有匹配的命令或 session';
      list.appendChild(empty);
    }
  }
  installCommandPaletteHotkey();
  function fmtStatusNum(n) { return n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(n); }
  renderStatusStrip();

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
    if (!expanded) return 'devinpp-hud-ok';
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
      rowEl.onclick = () => { const a = r.el ? r.el.querySelector('a[href*=\"' + r.uuid + '\"]') : null; if (a) a.click(); };
      rowEl.style.cursor = 'pointer';
      panel.appendChild(rowEl);
    }
    // local sessions — passive monitoring, expandable detail, live-merge from devinpp ledger
    const locals = (state && state.locals) || [];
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
      for (const ls of ((state && state.sessions) || [])) ledgerBySess[ls.id || ''] = ls;
      function fmtNum(n) { return n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(n); }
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
            fetch('http://127.0.0.1:' + (state && state.port || 3426) + '/api/queue/cancel', {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-devinpp-token': String((state && state.localWriteToken) || '') },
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
          fetch('http://127.0.0.1:' + (state && state.port || 3426) + '/api/priority', localWriteInit({ sessionId: l.id, priority: next }))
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
            fetch('http://127.0.0.1:' + (state && state.port || 3426) + '/api/watch?force=1&session=' + encodeURIComponent(l.id), localWriteInit())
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
          kv('缓存保温', l.cacheKeepaliveAuto ? (state.features?.cacheKeepalive ? '自动开启 · 实验' : '已开启 · 全局关闭') : '关闭/可手动', l.cacheKeepaliveAuto ? '#d9a13c' : null, '实验功能：保温是真实可见的最小 OK prompt，会占用免费模型速率份额');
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
              fetch('http://127.0.0.1:' + (state && state.port || 3426) + '/api/cache-keepalive', localWriteInit({ sessionId: l.id }))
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
              fetch('http://127.0.0.1:' + (state && state.port || 3426) + '/api/cache-keepalive', localWriteInit({ sessionId: l.id, auto: next }))
                .then(() => { auto.textContent = next ? '已开启' : '已关闭'; })
                .catch(() => { auto.textContent = '失败'; auto.disabled = false; });
            };
            if (isFree) cacheRow.appendChild(warm);
            cacheRow.appendChild(auto);
            det.appendChild(cacheRow);
          }
          if ((l.watching || isActive || needsRescue) && state.features && state.features.rescueQueue !== false) {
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
              fetch('http://127.0.0.1:' + (state && state.port || 3426) + '/api/steer', localWriteInit({ sessionId: l.id, text }))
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
              fetch('http://127.0.0.1:' + (state && state.port || 3426) + '/api/queue', localWriteInit({ sessionId: l.id }))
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
      el.textContent = text;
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
  return 'devinpp-hud-ok';
})(STATE_PLACEHOLDER)
`;

export function buildExpression(state: unknown): string {
  return HUD_PAYLOAD.replace('STATE_PLACEHOLDER', () => JSON.stringify(state));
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
  #getState: () => Promise<unknown>;
  #msgId = 0;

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
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.state = 'detached';
  }

  async tick(): Promise<InjectorState> {
    const target = await findWorkbenchTarget(this.#port);
    if (!target?.webSocketDebuggerUrl) {
      this.state = 'detached';
      return this.state;
    }
    this.state = 'attached';
    try {
      const appState = await this.#getState();
      const result = await this.evaluate(target.webSocketDebuggerUrl, buildExpression(appState));
      this.state = result === 'devinpp-hud-ok' ? 'live' : 'stale';
    } catch (e) {
      this.lastError = e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300);
      this.state = 'stale';
    }
    return this.state;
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
