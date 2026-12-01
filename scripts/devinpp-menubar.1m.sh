#!/bin/bash
# xbar/SwiftBar plugin. Copy or symlink into the xbar/SwiftBar plugins folder.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
node --input-type=module <<'NODE'
const state = await fetch('http://127.0.0.1:3426/api/state').then((r) => r.json()).catch(() => null);
if (!state) {
  console.log('D++ off | color=#d95c5c');
  console.log('---');
  console.log('daemon offline');
  process.exit(0);
}
const locals = state.locals || [];
const count = (status) => locals.filter((l) => l.assessment?.status === status).length;
const rescue = count('needs_rescue');
const active = count('possibly_active');
const risk = count('at_risk');
const color = rescue ? '#d9a13c' : risk ? '#d95c5c' : active ? '#5b8dd9' : '#3fb970';
console.log(`D++ ${rescue ? rescue + '救' : active ? active + '跑' : risk ? risk + '险' : '稳'} | color=${color}`);
console.log('---');
console.log(`要救 ${rescue} · 可能在跑 ${active} · 风险 ${risk} · 空闲 ${count('idle')}`);
for (const l of locals.filter((x) => x.assessment?.status === 'needs_rescue').slice(0, 5)) {
  console.log(`${l.id} — ${l.assessment?.label || '要救'}`);
}
console.log('---');
console.log('打开 Devin++ 控制面 | href=http://127.0.0.1:3426/');
console.log(`Cost Guard: ${state.policy?.mode || '?'}${state.policy?.masterSwitch ? '' : '（总开关关）'}`);
NODE
