import assert from 'node:assert/strict';
import test from 'node:test';
import { detectCooldown } from './detectors.ts';
import { stoppedStats, usageFrom } from './events.ts';
import { replayTranscript } from './ledger.ts';
import { HUD_PAYLOAD } from './injector.ts';
import { AcpClient } from './acp-client.ts';
import { assessLocalSession } from './session-state.ts';

test('spike fixture exposes usage and turn stats', () => {
  const events = replayTranscript('fixtures/spike-session.jsonl');
  const usage = events.filter((e) => e.type === 'usage').map(usageFrom).at(-1);
  assert.equal(usage?.used, 16532);
  assert.equal(usage?.size, 262000);
  assert.equal(usage?.cachedReadTokens, 4841);
  const stop = events.filter((e) => e.type === 'agent_stopped').map(stoppedStats).at(-1);
  assert.equal(stop?.modelLabel, 'SWE-2 High');
  assert.equal(stop?.ttftMs, 3705);
  assert.equal(stop?.tokensPerSec, 2500);
});

test('cooldown fixture triggers detector', () => {
  const events = replayTranscript('fixtures/cooldown-session.jsonl');
  const alerts = detectCooldown(events);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].kind, 'cooldown');
  assert.equal(alerts[0].evidence.resetSeconds, 3420);
  assert.match(alerts[0].message, /57m/);
});

test('agent stopped dimensions expose cached input tokens', () => {
  const stop = stoppedStats({
    type: 'agent_stopped',
    at: new Date(0).toISOString(),
    data: { cause: 'complete', stats: { responseDimensions: [{ uid: 'cached_input_tokens', kind: { value: 123 } }] } },
  });
  assert.equal(stop.cachedInputTokens, 123);
});


test('active local sessions expose confirmed forced takeover action', () => {
  assert.match(HUD_PAYLOAD, /接管/);
  assert.match(HUD_PAYLOAD, /确认中断/);
  assert.match(HUD_PAYLOAD, /当前回合会被取消/);
  assert.match(HUD_PAYLOAD, /force=1&session=/);
  assert.match(HUD_PAYLOAD, /api\/watch/);
});

test('forced close uses the protocol force metadata without inventing load params', async () => {
  const original = AcpClient.prototype.request;
  const calls: Array<{ method: string; params: unknown }> = [];
  AcpClient.prototype.request = function request(method: string, params?: unknown) {
    calls.push({ method, params });
    return Promise.resolve({});
  };
  try {
    const client = Object.create(AcpClient.prototype) as AcpClient;
    await client.closeSession('session-x', { force: true });
    await client.sessionLoad('session-x', '/tmp/repo', []);
  } finally {
    AcpClient.prototype.request = original;
  }
  assert.deepEqual(calls, [
    { method: 'session/close', params: { sessionId: 'session-x', _meta: { 'cognition.ai/force': true } } },
    { method: 'session/load', params: { sessionId: 'session-x', cwd: '/tmp/repo', mcpServers: [] } },
  ]);
});


test('local session state model separates active uncertainty from rescue need', () => {
  const active = assessLocalSession({ lastRole: 'user', lastNodeAt: 970, nowSec: 1000, watching: false, lockAlive: true, model: 'swe-2-high', tokens: 1000 });
  assert.equal(active.status, 'possibly_active');
  assert.equal(active.confidence, 'inferred');

  const rescue = assessLocalSession({ lastRole: 'user', lastNodeAt: 100, nowSec: 1000, watching: true, lockAlive: true, model: 'swe-2-high', tokens: 1000 });
  assert.equal(rescue.status, 'needs_rescue');
  assert.equal(rescue.label, '未完成回合');

  const idle = assessLocalSession({ lastRole: 'assistant', lastNodeAt: 100, nowSec: 1000, watching: false, lockAlive: false, model: 'swe-2-high', tokens: 1000 });
  assert.equal(idle.status, 'idle');
});

test('local session state model treats alerts as observed rescue evidence and cost risks separately', () => {
  const cooldown = assessLocalSession({ lastRole: 'assistant', lastNodeAt: 100, nowSec: 1000, watching: false, lockAlive: false, alerts: [{ kind: 'cooldown', at: new Date(990_000).toISOString(), resetSeconds: 60 }], model: 'swe-2-high', tokens: 1000 });
  assert.equal(cooldown.status, 'needs_rescue');
  assert.equal(cooldown.confidence, 'observed');

  const staleCooldown = assessLocalSession({ lastRole: 'assistant', lastNodeAt: 100, nowSec: 1000, watching: false, lockAlive: false, alerts: [{ kind: 'cooldown', at: new Date(100_000).toISOString(), resetSeconds: 60 }], model: 'swe-2-high', tokens: 1000 });
  assert.equal(staleCooldown.status, 'idle');

  const risk = assessLocalSession({ lastRole: 'assistant', lastNodeAt: 100, nowSec: 1000, watching: false, lockAlive: false, model: 'paid-model', tokens: 220000, contextWindow: 262000 });
  assert.equal(risk.status, 'at_risk');
  assert.deepEqual(risk.risks, ['非免费模型', '上下文超过 80%']);
});
