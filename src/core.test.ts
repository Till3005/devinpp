import assert from 'node:assert/strict';
import test from 'node:test';
import { detectCooldown } from './detectors.ts';
import { stoppedStats, usageFrom } from './events.ts';
import { replayTranscript } from './ledger.ts';
import { HUD_PAYLOAD } from './injector.ts';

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


test('active local sessions expose forced takeover action', () => {
  assert.match(HUD_PAYLOAD, /接管/);
  assert.match(HUD_PAYLOAD, /force=1&session=/);
  assert.match(HUD_PAYLOAD, /api\/watch/);
});
