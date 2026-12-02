#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
const promptFile = process.env.DEVINPP_FAKE_PROMPT_FILE;
const config = { model: 'swe-2-high', speed: 'standard' };
let buffer = '';
function send(message) { process.stdout.write(JSON.stringify(message) + '\n'); }
function configOptions() { return Object.entries(config).map(([id, currentValue]) => ({ id, currentValue })); }
function reply(message, result) { send({ jsonrpc: '2.0', id: message.id, result }); }
function usage(sessionId, used) {
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used, size: 1000, _meta: { 'cognition.ai/inputTokens': used, 'cognition.ai/outputTokens': 1, 'cognition.ai/cachedReadTokens': 0 } } } });
}
function stopped(sessionId) {
  send({ jsonrpc: '2.0', method: '_cognition.ai/agent_stopped', params: { sessionId, cause: 'complete', stats: { inputTokens: 700, outputTokens: 1, ttftMs: 1, tokensPerSec: 1, toolCalls: 0, filesChanged: 0, commandsRun: 0, modelLabel: 'SWE-2 High' } } });
}
process.stdin.on('data', (chunk) => {
  buffer += chunk.toString();
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (!message.method) continue;
    if (message.method === 'initialize') reply(message, { protocolVersion: 1 });
    else if (message.method === 'authenticate') reply(message, {});
    else if (message.method === 'session/load') {
      reply(message, { sessionId: message.params.sessionId, configOptions: configOptions() });
      setTimeout(() => { usage(message.params.sessionId, 720); stopped(message.params.sessionId); }, 20);
    } else if (message.method === 'session/set_config_option') {
      config[message.params.configId] = message.params.value;
      reply(message, { configOptions: configOptions() });
    } else if (message.method === 'session/prompt') {
      const text = (message.params.prompt || []).map((part) => part.text || '').join('\n');
      if (promptFile) writeFileSync(promptFile, text);
      if (text === '/compact') setTimeout(() => { usage(message.params.sessionId, 260); send({ jsonrpc: '2.0', method: '_cognition.ai/compaction', params: { sessionId: message.params.sessionId, status: 'completed', success: true } }); stopped(message.params.sessionId); }, 10);
      setTimeout(() => reply(message, { stopReason: 'end_turn', usage: { totalTokens: 1 } }), 20);
    } else if (message.id !== undefined) reply(message, {});
  }
});
