#!/usr/bin/env node
// Deterministic fake devin CLI for cli-bridge tests.
const args = process.argv.slice(2);
const cmd = args.join(' ');
if (args[0] === '--version') {
  console.log(process.env.FAKE_DEVIN_VERSION || '3000.17.22');
} else if (cmd === 'daemon status') {
  console.log('Devin daemon running (pid 4242), 7 sessions loaded');
} else if (cmd === 'sandbox setup') {
  console.log('sandbox supported: yes');
} else if (cmd === 'mcp list') {
  if (process.env.FAKE_MCP_EMPTY === '1') console.log('No MCP servers configured');
  else console.log('linear  http  enabled  https://mcp.linear.app/mcp\nlocalfs  stdio  disabled  npx server');
} else if (cmd === 'rules list') {
  console.log('global_rules  rule  global\nrepo_rules  rule  repo');
} else if (cmd === 'plugins list') {
  console.log('devinpp-context-guard@1.2.0  user\nexample-plugin@0.3.1  community');
} else if (cmd === 'doctor --json') {
  console.log(JSON.stringify({ ok: true, checks: [{ check: 'auth', status: 'pass', detail: 'token valid' }, { check: 'network', status: 'warn', detail: 'slow' }] }));
} else if (cmd === 'daemon start' || cmd === 'daemon stop') {
  console.log('daemon ' + args[1] + ' ok');
} else if (args[0] === 'mcp' && ['enable', 'disable', 'remove'].includes(args[1])) {
  console.log('mcp ' + args[1] + ' ' + args[2] + ' ok');
} else if (args[0] === 'mcp' && args[1] === 'add') {
  console.log('mcp add ok');
} else if (args[0] === 'plugins' && ['update', 'prune'].includes(args[1])) {
  console.log('plugins ' + args[1] + ' ok');
} else if (args[0] === 'forward') {
  console.log('forwarding ' + args[1] + ' ' + args[2]);
  setInterval(() => {}, 60000);
} else {
  console.error('unknown command: ' + cmd);
  process.exit(1);
}
