#!/bin/bash
# xbar/SwiftBar plugin. Copy or symlink into the xbar/SwiftBar plugins folder.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
SCRIPT_PATH="$0" node --input-type=module <<'NODE'
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

let scriptDir = '';
try { scriptDir = dirname(realpathSync(process.env.SCRIPT_PATH || '')); } catch {}
const ledgerDir = process.env.DEVINPP_LEDGER_DIR
  ?? (process.env.DEVINPP_DATA_DIR ? join(process.env.DEVINPP_DATA_DIR, 'ledger') : (scriptDir ? join(dirname(scriptDir), '.devinpp') : ''));
let port = Number(process.env.DEVINPP_PORT) || 3426;
try {
  const discovered = Number(JSON.parse(readFileSync(join(ledgerDir, 'daemon.json'), 'utf8'))?.port);
  if (Number.isInteger(discovered) && discovered > 0) port = discovered;
} catch {}
const base = 'http://127.0.0.1:' + port;
const siblingAction = scriptDir ? join(scriptDir, 'devinpp-xbar-action.sh') : '';
const state = await fetch(base + '/api/state').then((r) => r.json()).catch(() => null);
const repoAction = state?.repoRoot ? join(state.repoRoot, 'scripts', 'devinpp-xbar-action.sh') : '';
const action = siblingAction && existsSync(siblingAction) ? siblingAction : repoAction || siblingAction;
const cloud = await fetch(base + '/api/cloud').then((r) => r.json()).catch(() => null);
const cloudUsage = await fetch(base + '/api/cloud-usage').then((r) => r.json()).catch(() => null);
if (!state) {
  console.log('D++ off | color=#d95c5c');
  console.log('---');
  console.log('daemon offline');
  process.exit(0);
}
const locals = state.locals || [];
const count = (status) => locals.filter((l) => l.assessment?.status === status).length;
const questionItems = locals.filter((l) => l.assessment?.status === 'waiting_question');
const permissionItems = locals.filter((l) => l.assessment?.status === 'waiting_permission');
const rescueItems = locals.filter((l) => l.assessment?.status === 'needs_rescue');
const workingItems = locals.filter((l) => l.assessment?.status === 'working');
const activeItems = locals.filter((l) => l.assessment?.status === 'possibly_active');
const riskItems = locals.filter((l) => l.assessment?.status === 'at_risk');
const question = questionItems.length;
const permission = permissionItems.length;
const rescue = rescueItems.length;
const working = workingItems.length;
const active = activeItems.length;
const running = working + active;
const risk = riskItems.length;
const color = question || permission ? '#d9a13c' : rescue ? '#d9a13c' : risk ? '#d95c5c' : running ? '#5b8dd9' : '#3fb970';
const mode = state.policy?.mode || '?';
const badge = [];
if (question) badge.push(question + '问');
if (permission) badge.push(permission + '权');
if (rescue) badge.push(rescue + '救');
if (running) badge.push(running + '跑');
if (!badge.length && risk) badge.push(risk + '险');
console.log(`D++ ${badge.length ? badge.join(' ') : '稳'} | color=${color}`);
console.log('---');
const pendingQueue = (state.queue || []).filter((q) => q.state === 'pending');
const dispatching = new Set(state.dispatching || []);
const quotaPct = Math.round(Number(cloud?.quota?.weekly_percentage ?? NaN));
console.log(`等答 ${question} · 等权 ${permission} · 要救 ${rescue} · 运行 ${running} · 风险 ${risk} · 空闲 ${count('idle')}`);
console.log(`Cost Guard ${mode}${state.policy?.masterSwitch ? '' : ' · 总开关关'} | color=${mode === 'enforce' ? '#3fb970' : mode === 'warn' ? '#d9a13c' : '#d95c5c'}`);
if (Number.isFinite(quotaPct)) console.log(`本周额度 ${quotaPct}% | color=${quotaPct >= 90 ? '#d95c5c' : quotaPct >= 80 ? '#d9a13c' : '#3fb970'}`);
const quotaBurn = cloudUsage?.quotaBurn;
if (quotaBurn && !quotaBurn.decreased) {
  const delta = Number(quotaBurn.deltaPercentage).toFixed(2).replace(/\.00$/, '');
  const rate = Number(quotaBurn.percentagePerHour).toFixed(2).replace(/\.00$/, '');
  const projection = quotaBurn.projectedHoursToFull != null ? quotaBurn.projectedHoursToFull === 0 ? ' · 估算已到期' : ` · 约${quotaBurn.projectedHoursToFull < 1 ? Math.max(1, Math.round(quotaBurn.projectedHoursToFull * 60)) + 'm' : quotaBurn.projectedHoursToFull.toFixed(1) + 'h'}到100%` : '';
  console.log(`24h周额消耗 +${delta}点 · ${rate}点/h${projection} | color=${quotaBurn.projectedHoursToFull != null && quotaBurn.projectedHoursToFull < 24 ? '#d95c5c' : quotaBurn.deltaPercentage > 0 ? '#d9a13c' : '#8a8f98'}`);
}
if (pendingQueue.length || dispatching.size) console.log(`续跑队列 ${pendingQueue.length} 待跑 · ${dispatching.size} 续跑中 | color=${pendingQueue.length ? '#d9a13c' : '#5b8dd9'}`);
else console.log('续跑队列 空');
if (pendingQueue.length) console.log(`全部取消待跑（不撤回已发送） | bash=${action} param1=cancel-all terminal=false refresh=true`);
if (state.probe?.state) {
  const stale = state.probe.freshness === 'stale';
  const baseLabel = state.probe.state === 'limited' ? '限流中' : state.probe.state === 'available' ? '可用' : '异常';
  const label = stale ? (state.probe.state === 'limited' ? '限流待重测' : '需重测') : baseLabel;
  const ok = !stale && state.probe.state === 'available';
  console.log(`限流探针 ${label}${state.probe.resetAt ? ' · reset ' + state.probe.resetAt.slice(11, 19) : ''} | color=${ok ? '#3fb970' : '#d9a13c'}`);
} else console.log('限流探针 未运行');
console.log(`探测限流（一次最小调用） | bash=${action} param1=probe terminal=false refresh=true`);
console.log(`打开 Devin++ 控制面 | href=${base}/`);
console.log('---');
if (questionItems.length || permissionItems.length) {
  console.log('等你处理');
  for (const l of [...questionItems, ...permissionItems].slice(0, 6)) {
    const detail = l.liveHook?.toolSummary || l.liveHook?.toolName || l.assessment?.label || '';
    console.log(`${l.assessment?.status === 'waiting_question' ? '问' : '权'} ${l.id}${detail ? ' — ' + detail : ''} | href=${base}/#session-${l.id}`);
  }
  console.log('---');
}
if (rescueItems.length) {
  console.log('要救');
  for (const l of rescueItems.slice(0, 5)) {
    const ctx = l.ctx ? ` · ctx ${Math.round((l.ctx.used / Math.max(1, l.ctx.size)) * 100)}%` : '';
    const q = pendingQueue.find((item) => item.sessionId === l.id);
    const run = dispatching.has(l.id) ? ' · 续跑中' : q ? ` · 排队 P${q.priority ?? l.priority ?? 50}` : '';
    console.log(`${l.id} — ${l.assessment?.label || '要救'}${ctx}${run}`);
    console.log(`--排队恢复 | bash=${action} param1=queue param2=${l.id} terminal=false refresh=true`);
    console.log(`--立即恢复（确认后发送） | bash=${action} param1=dispatch param2=${l.id} terminal=false refresh=true`);
    if (!l.watching) console.log(`--接管 watch（会中断当前回合） | bash=${action} param1=watch param2=${l.id} terminal=false refresh=true`);
  }
  console.log('---');
}
const runningItems = [...workingItems, ...activeItems];
if (runningItems.length) {
  console.log('运行中');
  for (const l of runningItems.slice(0, 6)) {
    const tool = l.liveHook?.toolName ? ` · ${l.liveHook.toolName}` : '';
    console.log(`${l.id}${tool}${l.watching ? ' · watching' : ''} | href=${base}/#session-${l.id}`);
    if (l.watching) console.log(`--停止 watch | bash=${action} param1=unwatch param2=${l.id} terminal=false refresh=true`);
  }
  console.log('---');
}
if (riskItems.length) {
  console.log('风险');
  for (const l of riskItems.slice(0, 4)) console.log(`${l.id} — ${(l.assessment?.risks || []).join('、') || '成本风险'}`);
  console.log('---');
}
console.log(`检查更新 | href=${base}/#settings`);
console.log(`切换 enforce | bash=${action} param1=policy-enforce terminal=false refresh=true`);
console.log(`切换 warn | bash=${action} param1=policy-warn terminal=false refresh=true`);
NODE
