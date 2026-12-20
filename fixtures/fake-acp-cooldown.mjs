#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs';

if (process.argv.includes('models') && process.argv.includes('list')) {
  console.log(`SWE-2 (swe-2)
  swe-2-high                                                                 SWE-2 High  [262K context, Free]
  swe-2-high-lightning                                                       SWE-2 High Ultrafast  [262K context, $1 / 1M Input · $0.1 / 1M Cached input · $5 / 1M Output]
`);
  process.exit(0);
}
const promptFile = process.env.DEVINPP_FAKE_PROMPT_FILE;
const config = { model: 'swe-2-high', speed: 'standard' };
let buffer = '';

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}
function configOptions() {
  return Object.entries(config).map(([id, currentValue]) => ({ id, currentValue }));
}
function reply(message, result) {
  send({ jsonrpc: '2.0', id: message.id, result });
}

process.stdin.on('end', () => process.exit(0));

process.stdin.on('data', (chunk) => {
  buffer += chunk.toString();
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (!message.method) continue;
    if (process.env.DEVINPP_FAKE_RPC_LOG) appendFileSync(process.env.DEVINPP_FAKE_RPC_LOG, JSON.stringify({ method: message.method, params: message.params ?? {} }) + '\n');
    if (message.method === 'initialize') reply(message, { protocolVersion: 1 });
    else if (message.method === 'authenticate') reply(message, {});
    else if (message.method === 'session/new') {
      reply(message, { sessionId: process.env.DEVINPP_FAKE_NEW_SESSION_ID ?? 'fake-probe', configOptions: configOptions() });
    } else if (message.method === 'session/load') {
      if (process.env.DEVINPP_FAKE_LOAD_MARK_FILE) writeFileSync(process.env.DEVINPP_FAKE_LOAD_MARK_FILE, String(message.params.sessionId));
      const failedLoads = (process.env.DEVINPP_FAKE_FAIL_LOAD_IDS ?? '').split(',').filter(Boolean);
      if (failedLoads.includes(message.params.sessionId)) {
        send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'session load failed' } });
        continue;
      }
      const lockedLoads = (process.env.DEVINPP_FAKE_LOCK_LOAD_IDS ?? '').split(',').filter(Boolean);
      if (lockedLoads.includes(message.params.sessionId)) {
        send({ jsonrpc: '2.0', id: message.id, error: { code: -32015, message: `Session '${message.params.sessionId}' is already open in another process (PID 1). Close the other instance before opening it here.` } });
        continue;
      }
      const finishLoad = () => {
        reply(message, { sessionId: message.params.sessionId, configOptions: configOptions() });
        if (process.env.DEVINPP_FAKE_LIMITED === '1') setTimeout(() => send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: message.params.sessionId,
            update: { sessionUpdate: 'error', message: 'model_cooldown free model rate limit 429', reset_seconds: 1 },
          },
        }), 20);
      };
      const loadDelay = Number(process.env.DEVINPP_FAKE_SLOW_LOAD_MS ?? 0);
      if (loadDelay > 0) setTimeout(finishLoad, loadDelay);
      else finishLoad();
    } else if (message.method === 'session/cancel') {
      if (process.env.DEVINPP_FAKE_CANCEL_FILE) writeFileSync(process.env.DEVINPP_FAKE_CANCEL_FILE, String(message.params?.sessionId ?? ''));
    } else if (message.method === 'session/list') {
      if (process.env.DEVINPP_FAKE_HANG_LIST !== '1') reply(message, { sessions: [] });
    } else if (message.method === 'session/set_config_option') {
      config[message.params.configId] = message.params.value;
      reply(message, { configOptions: configOptions() });
    } else if (message.method === 'session/prompt') {
      const text = (message.params.prompt || []).map((part) => part.text || '').join('\n');
      if (promptFile) writeFileSync(promptFile, text);
      if (process.env.DEVINPP_FAKE_PROMPT_COUNT_FILE) appendFileSync(process.env.DEVINPP_FAKE_PROMPT_COUNT_FILE, 'x\n');
      const respond = () => {
        if (process.env.DEVINPP_FAKE_HANG_PROMPT === '1') {
          // Leave the request unanswered to exercise probe deadlines.
        } else if (process.env.DEVINPP_FAKE_LIMITED === '1') {
          send({ jsonrpc: '2.0', id: message.id, error: { code: 429, message: 'model_cooldown free model rate limit reset 2s' } });
        } else {
          if (process.env.DEVINPP_FAKE_LIMITED === 'notify') setTimeout(() => send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: message.params.sessionId,
              update: { sessionUpdate: 'error', message: 'model_cooldown free model rate limit 429', reset_seconds: 1 },
            },
          }), 20);
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: message.params.sessionId,
              update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: process.env.DEVINPP_FAKE_OUTPUT ?? 'OK' } },
            },
          });
          reply(message, { stopReason: process.env.DEVINPP_FAKE_STOP_REASON ?? 'end_turn', usage: { totalTokens: 2, inputTokens: 1, outputTokens: Number(process.env.DEVINPP_FAKE_OUTPUT_TOKENS ?? 1) } });
        }
      };
      const promptDelay = Number(process.env.DEVINPP_FAKE_PROMPT_DELAY_MS ?? 0);
      if (promptDelay > 0) setTimeout(respond, promptDelay);
      else respond();
    } else if (message.id !== undefined) reply(message, {});
  }
});
