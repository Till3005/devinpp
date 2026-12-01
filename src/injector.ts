// CDP injector: pushes daemon state into the real Devin Desktop workbench.
// Design: the payload is idempotent, so the poll loop re-evaluating it IS the
// re-injection mechanism — no lifecycle event subscription needed.

export type InjectorState = 'detached' | 'attached' | 'live' | 'stale';

export interface HudSession {
  id: string;
  watching: boolean;
  ctx: { used: number; size: number; input: number; output: number; cache: number } | null;
  turn: { model: string | null; ttftMs: number | null; tps: number | null; cause: string | null } | null;
  cost: { acu: number; credit: number } | null;
  alerts: { severity: string; kind: string; message: string }[];
}

export const HUD_PAYLOAD = `
(function hud(state) {
  const ID = 'devinpp-hud';
  if (state && state.features && state.features.hud === false) {
    const off = document.getElementById(ID);
    if (off) off.remove();
    return 'devinpp-hud-disabled';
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
  const cloud = window.__devinppCloud = window.__devinppCloud || { token: null, sessions: {}, quota: null, quotaAt: 0 };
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
      out.push({ uuid: m[1], rowText: txt.slice(0, 120), el: row });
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
  const orgEntry = performance.getEntriesByType('resource').map((e) => e.name).find((n) => /\\/api\\/org-[0-9a-f-]+\\/billing\\/quota/.test(n) || /\\/api\\/organizations\\/org-[0-9a-f-]+/.test(n));
  const orgM = orgEntry ? orgEntry.match(/\\/(org-[0-9a-f-]+)\\//) : null;
  const org = orgM ? orgM[1] : null;
  if (org && now - cloud.quotaAt > 120000) {
    cloud.quotaAt = now;
    cloudFetch(org + '/billing/quota/usage', (d) => { cloud.quota = d; });
  }

  if (!cloud.reportedAt || now - cloud.reportedAt > 30000) {
    cloud.reportedAt = now;
    const snapshot = {
      at: new Date(now).toISOString(),
      quota: cloud.quota,
      sessions: rows.slice(0, 8).map((r) => {
        const c = cloud.sessions[r.uuid] || {};
        const p = parseRow(r.rowText);
        return {
          uuid: r.uuid,
          title: p.title,
          sidebarStatus: p.status,
          open: r.uuid === openUuid,
          acuUsed: c.billing ? c.billing.acu_used : null,
          acuLimit: c.billing ? c.billing.max_acu_limit : null,
          childSessionCount: c.billing ? c.billing.child_session_count : null,
          overageDollars: c.billing ? c.billing.overage_dollars : null,
        };
      }),
    };
    fetch('http://127.0.0.1:' + (state && state.port || 3426) + '/api/cloud', { method: 'POST', body: JSON.stringify(snapshot) }).catch(() => {});
  }
  // ---- mount --------------------------------------------------------------
  function findMount() {
    const sb = [...document.querySelectorAll('div')].find((e) => (e.className || '').toString().includes('group/sidebar'));
    if (sb) {
      const col = [...sb.querySelectorAll('div')].find((c) => {
        const cls = (c.className || '').toString();
        return cls.includes('grow') && cls.includes('flex-col') && !cls.includes('overflow');
      });
      if (col) return { el: col, kind: 'sidebar' };
      return { el: sb, kind: 'sidebar' };
    }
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
  } else if (mount && mount.kind === 'sidebar') {
    const siblings = [...mount.el.children].filter((c) => c !== panel);
    const anchor = siblings[siblings.length - 1] || null;
    const misplaced = panel.parentElement !== mount.el || (anchor && (panel.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_PRECEDING));
    if (misplaced) { if (anchor) mount.el.insertBefore(panel, anchor); else mount.el.appendChild(panel); }
  }
  const inSidebar = mount && mount.kind === 'sidebar' && panel.parentElement === mount.el;
  panel.style.cssText = inSidebar
    ? 'flex-shrink:0;border-top:1px solid rgba(255,255,255,0.08);padding:8px 12px 10px;font:12px/1.5 Inter,ui-sans-serif,system-ui,sans-serif;color:rgba(255,255,255,0.9);user-select:none;max-height:280px;overflow-y:auto;'
    : 'display:flex;align-items:center;height:22px;font:12px/22px Inter,-apple-system,system-ui,sans-serif;color:rgba(255,255,255,0.9);white-space:nowrap;';
  panel.textContent = '';
  function short(t, n) { return t.length > n ? t.slice(0, n - 1) + '…' : t; }
  function acuColor(acu, limit) {
    if (acu <= 0) return '#3fb970';
    if (limit && acu / limit > 0.8) return '#d95c5c';
    return '#d9a13c';
  }
  if (inSidebar) {
    let expanded = true;
    try { expanded = localStorage.getItem('devinpp.hud.expanded') !== '0'; } catch (e) {}
    // header: brand + org quota truth
    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:11px;font-weight:600;letter-spacing:0.04em;color:rgba(255,255,255,0.45);cursor:pointer;padding:1px 0;';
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
      q.style.color = wk >= 80 ? '#d95c5c' : wk >= 50 ? '#d9a13c' : 'rgba(255,255,255,0.6)';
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
      det.style.cssText = 'margin:4px 0 6px;padding:6px 8px;border-radius:6px;background:rgba(255,255,255,0.04);font-size:11px;line-height:1.7;';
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
      rowEl.style.cssText = 'display:flex;align-items:center;gap:6px;padding:2px 2px;border-radius:4px;cursor:default;';
      const billingBits = [];
      if (c && c.billing) {
        billingBits.push('ACU: ' + c.billing.acu_used + (c.billing.max_acu_limit ? ' / 限额 ' + c.billing.max_acu_limit : ''));
        if (c.billing.acu_used_including_child_sessions !== c.billing.acu_used) billingBits.push('含子会话: ' + c.billing.acu_used_including_child_sessions);
        if (c.billing.overage_dollars) billingBits.push('透支: $' + c.billing.overage_dollars);
      } else {
        billingBits.push('ACU: 读取中或未拉取');
      }
      rowEl.title = p.title + '\\n' + (p.status ? '侧栏状态: ' + p.status + '\\n' : '') + billingBits.join('\\n') + '\\nuuid: ' + r.uuid + '\\n数据源: app.devin.ai 计费 API（渲染进程内实测认证）';
      rowEl.onmouseenter = () => { rowEl.style.background = 'rgba(255,255,255,0.06)'; };
      rowEl.onmouseleave = () => { rowEl.style.background = ''; };
      const active = r.uuid === openUuid;
      const dot = document.createElement('span');
      const busy = /working/i.test(p.status);
      const failed = /failed/i.test(p.status);
      dot.style.cssText = 'width:6px;height:6px;border-radius:50%;flex-shrink:0;background:' + (failed ? '#d95c5c' : busy ? '#3fb970' : 'rgba(255,255,255,0.3)') + ';';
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
      lhead.style.cssText = 'margin-top:8px;padding-top:6px;border-top:1px solid rgba(255,255,255,0.08);font-size:10px;font-weight:600;letter-spacing:0.06em;color:rgba(255,255,255,0.4);display:flex;justify-content:space-between;';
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
        lrow.style.cssText = 'display:flex;align-items:center;gap:6px;padding:2px 2px;border-radius:4px;cursor:pointer;';
        const ldot = document.createElement('span');
        const assessment = l.assessment || {};
        const status = assessment.status || 'unknown';
        const isActive = status === 'possibly_active';
        const needsRescue = status === 'needs_rescue';
        const statusColor = needsRescue ? '#d9a13c' : isActive ? '#3fb970' : status === 'at_risk' ? '#d95c5c' : '#5a9bd9';
        ldot.style.cssText = 'width:6px;height:6px;border-radius:50%;flex-shrink:0;background:' + statusColor + ';';
        const lname = document.createElement('span');
        lname.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:rgba(255,255,255,0.75);';
        lname.textContent = short(l.title || l.id, 20);
        const lmeta = document.createElement('span');
        lmeta.style.cssText = 'flex-shrink:0;font-size:11px;color:rgba(255,255,255,0.45);';
        lmeta.textContent = assessment.label || (l.tokens ? fmtNum(l.tokens) + ' 峰值前文' : '—');
        lrow.appendChild(ldot); lrow.appendChild(lname); lrow.appendChild(lmeta);
        if ((needsRescue || isActive) && !(liveRaw && liveRaw.watching)) {
          window.__devinppArm = window.__devinppArm || {};
          const armKey = 'take:' + l.id;
          const armed = (window.__devinppArm[armKey] || 0) > Date.now() - 8000;
          const take = document.createElement('button');
          take.type = 'button';
          take.textContent = armed ? '确认中断' : '接管';
          take.title = armed
            ? '再次点击会强制关闭当前 ACP/Desktop 句柄；若 session 正在生成，当前回合会被取消。确认后开始 watch。'
            : '检测到最近 5 分钟内有活动。强制接管可能取消正在生成的回合；第一次点击仅进入确认状态。';
          take.style.cssText = 'flex-shrink:0;border:1px solid rgba(255,255,255,0.18);border-radius:4px;background:' + (armed ? 'rgba(217,92,92,0.22)' : 'rgba(63,185,112,0.14)') + ';color:' + (armed ? '#ff9a9a' : '#8ee0aa') + ';font-size:10px;padding:1px 5px;cursor:pointer;';
          take.onclick = (ev) => {
            ev.stopPropagation();
            if (!armed) {
              window.__devinppArm[armKey] = Date.now();
              take.textContent = '确认中断';
              return;
            }
            delete window.__devinppArm[armKey];
            take.disabled = true;
            take.textContent = '启动…';
            fetch('http://127.0.0.1:' + (state && state.port || 3426) + '/api/watch?force=1&session=' + encodeURIComponent(l.id), { method: 'POST' })
              .then(async (r) => {
                const body = await r.json().catch(() => ({}));
                take.textContent = !r.ok ? '失败' : body.pending ? '启动中' : '已接管';
              })
              .catch(() => { take.textContent = '失败'; });
          };
          lrow.appendChild(take);
        }
        lrow.onmouseenter = () => { lrow.style.background = 'rgba(255,255,255,0.06)'; };
        lrow.onmouseleave = () => { lrow.style.background = ''; };
        lrow.onclick = () => {
          try { localStorage.setItem(selKey, sel === l.id ? '' : l.id); } catch (e) {}
        };
        panel.appendChild(lrow);
        if (sel === l.id) {
          const det = document.createElement('div');
          det.style.cssText = 'margin:2px 0 6px;padding:6px 8px;border-radius:6px;background:rgba(255,255,255,0.04);font-size:11px;line-height:1.7;';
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
              barWrap.style.cssText = 'height:3px;border-radius:2px;background:rgba(255,255,255,0.08);margin:3px 0 5px;overflow:hidden;';
              const bar = document.createElement('div');
              bar.style.cssText = 'height:100%;width:' + pct + '%;background:' + (pct > 80 ? '#d95c5c' : pct > 50 ? '#d9a13c' : '#3fb970') + ';';
              barWrap.appendChild(bar);
              barWrap.title = '占已知上下文窗口 ' + fmtNum(ctxWin) + ' 的 ' + pct + '%（窗口来自 usage_update 或已验证 swe-2 事实）';
              det.appendChild(barWrap);
            }
          }
          if (l.turns) kv('消息轮次', String(l.turns));
          if (l.durationSec > 30) kv('运行时长', fmtDur(l.durationSec));
          if (l.tokensPerMin) kv('token 速率', '~' + fmtNum(l.tokensPerMin) + '/min', null, '被动估算: 累计 token ÷ 活跃时长 — 非生成速度，真实 TPS 需 watch');
          if (live) {
            if (live.turn) kv('实时 TPS', live.turn.tps != null ? String(Math.round(live.turn.tps)) : '—', '#3fb970', '来自 devinpp watch 实时流（usage_update 原值）');
            if (live.turn && live.turn.ttftMs != null) kv('TTFT', live.turn.ttftMs + ' ms');
            if (live.ctx && live.ctx.cache != null) kv('cache 命中', fmtNum(live.ctx.cache), null, '缓存命中不计入新鲜输入 — 省钱关键指标');
            if (live.ctx && live.ctx.used != null) kv('ctx 占用', fmtNum(live.ctx.used) + ' / ' + fmtNum(live.ctx.size || 262000));
          }
          const isFree = /swe-2/i.test(l.model || '');
          kv('ACU 费用', isFree ? '0（免费模型）' : '未知 — 本地 session 计费未在任何 API 暴露', isFree ? '#3fb970' : '#d9a13c', isFree ? 'swe-2 系列官方免费 — 但消耗速率限制额度，多开会话会互相挤占' : '诚实边界: 无数据源，不做推断');
          kv('额度影响', isFree ? '占用免费模型并发/速率份额' : '?', null, '免费模型限额是按 org 共享的 — 并行 session 会互相触发 429');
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
      panel.appendChild(item(short(p.title || r.uuid.slice(0, 8), 14) + (c && c.billing ? ' ' + c.billing.acu_used : ''), null, r.rowText));
    }
    panel.appendChild(item(total + ' ACU' + (counted ? '' : '?'), total === 0 && counted ? '#3fb970' : '#d9a13c', '已证实 ACU 合计（仅计数有计费数据的 session）'));
    if (cloud.quota) panel.appendChild(item('周 ' + cloud.quota.weekly_percentage + '%', cloud.quota.weekly_percentage >= 80 ? '#d95c5c' : null));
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

async function findWorkbenchTarget(port: number): Promise<CdpTarget | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
    const targets = (await res.json()) as CdpTarget[];
    return targets.find((t) => t.type === 'page' && t.url.startsWith('vscode-file://')) ?? targets.find((t) => t.type === 'page') ?? null;
  } catch {
    return null;
  }
}

export class CdpInjector {
  state: InjectorState = 'detached';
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
    } catch {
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
        else resolve(msg.result?.result?.value);
      };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('ws error')); };
    });
  }
}
