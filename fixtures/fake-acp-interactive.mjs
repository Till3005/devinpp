#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs';

if (process.argv.includes('models') && process.argv.includes('list')) {
  if (process.argv.includes('json') || process.argv.includes('--format')) {
    console.log(JSON.stringify({
      families: [{
        family_label: 'SWE',
        variants: [
          { model_uid: 'swe-2-high', label: 'SWE-2 High', cost_tier: 'free', max_context_tokens: 262000 },
          { model_uid: 'swe-2-max', label: 'SWE-2 Max', cost_tier: 'paid', max_context_tokens: 262000 },
        ],
      }],
    }));
  } else {
    console.log(`SWE-2 (swe-2)\n  swe-2-high                                                                 SWE-2 High  [262K context, Free]\n  swe-2-max                                                                  SWE-2 Max  [262K context, $1 / 1M Input]\n`);
  }
  process.exit(0);
}

const config = { model: 'swe-2-high', speed: 'standard' };
let buffer = '';
let promptRequest = null;
let questionAnswered = false;
let permissionAnswered = false;

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}
function reply(message, result) {
  send({ jsonrpc: '2.0', id: message.id, result });
}
function writeEnv(name, value) {
  const path = process.env[name];
  if (path) writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
}
function configOptions() {
  return [
    { id: 'model', currentValue: config.model, options: [{ value: 'swe-2-high' }, { value: 'swe-2-max' }] },
    { id: 'speed', currentValue: config.speed, options: [{ value: 'standard' }] },
  ];
}
function finishPrompt() {
  if (!promptRequest || !questionAnswered || !permissionAnswered) return;
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: promptRequest.params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: process.env.DEVINPP_FAKE_OUTPUT ?? 'interactive OK' } },
    },
  });
  reply(promptRequest, { stopReason: 'end_turn', usage: { totalTokens: 8, inputTokens: 1, outputTokens: 7 } });
  promptRequest = null;
}
function askQuestion() {
  send({
    jsonrpc: '2.0',
    id: 'interactive-question',
    method: 'elicitation/create',
    params: {
      sessionId: promptRequest.params.sessionId,
      message: 'Choose the implementation details',
      requestedSchema: {
        type: 'object',
        required: ['plan'],
        properties: {
          plan: { type: 'string', title: 'Plan', description: 'What should happen?', minLength: 2, maxLength: 200 },
          mode: { type: 'string', title: 'Mode', enum: ['fast', 'safe'], enumNames: ['Fast', 'Safe'], default: 'safe' },
        },
      },
    },
  });
}
function askPermission() {
  send({
    jsonrpc: '2.0',
    id: 'interactive-permission',
    method: 'session/request_permission',
    params: {
      sessionId: promptRequest.params.sessionId,
      title: 'Run dangerous cleanup',
      toolCall: { title: 'Execute command', kind: 'execute', rawInput: { command: 'rm -rf /tmp/fake-target' } },
      options: [
        { optionId: 'allow-once-secret', kind: 'allow_once', name: 'Allow once' },
        { optionId: 'allow-always-secret', kind: 'allow_always', name: 'Always allow' },
        { optionId: 'reject-once-secret', kind: 'reject_once', name: 'Reject once' },
        { optionId: 'reject-always-secret', kind: 'reject_always', name: 'Never allow' },
      ],
    },
  });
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
    if (!message.method) {
      if (message.id === 'interactive-question') {
        questionAnswered = true;
        writeEnv('DEVINPP_FAKE_ELICITATION_RESULT_FILE', message.result);
        askPermission();
        finishPrompt();
      } else if (message.id === 'interactive-permission') {
        permissionAnswered = true;
        writeEnv('DEVINPP_FAKE_PERMISSION_RESULT_FILE', message.result);
        finishPrompt();
      }
      continue;
    }
    if (message.method === 'initialize') {
      writeEnv('DEVINPP_FAKE_CAPABILITIES_FILE', message.params?.clientCapabilities ?? {});
      reply(message, { protocolVersion: 1 });
    } else if (message.method === 'authenticate') {
      reply(message, {});
    } else if (message.method === 'session/new') {
      reply(message, { sessionId: process.env.DEVINPP_FAKE_SESSION_ID ?? 'fake-interactive-session', configOptions: configOptions() });
    } else if (message.method === 'session/load') {
      reply(message, { sessionId: message.params.sessionId, configOptions: configOptions() });
    } else if (message.method === 'session/set_config_option') {
      config[message.params.configId] = message.params.value;
      if (process.env.DEVINPP_FAKE_CONFIG_WRITE_FILE) appendFileSync(process.env.DEVINPP_FAKE_CONFIG_WRITE_FILE, `${message.params.configId}=${message.params.value}\n`);
      reply(message, { configOptions: configOptions() });
    } else if (message.method === 'session/prompt') {
      promptRequest = message;
      writeEnv('DEVINPP_FAKE_PROMPT_FILE', (message.params.prompt ?? []).map((part) => part.text ?? '').join('\n'));
      askQuestion();
    } else if (message.method === 'session/close') {
      writeEnv('DEVINPP_FAKE_CLOSE_FILE', String(message.params?.sessionId ?? ''));
      reply(message, {});
    } else if (message.method === 'session/cancel') {
      writeEnv('DEVINPP_FAKE_CANCEL_FILE', String(message.params?.sessionId ?? ''));
    } else if (message.id !== undefined) {
      reply(message, {});
    }
  }
});
