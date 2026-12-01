import type { NormalizedEvent } from './events.ts';

export interface Alert {
  kind: 'cooldown' | 'stall' | 'repeated_error';
  severity: 'info' | 'warning' | 'critical';
  message: string;
  sessionId?: string;
  evidence: Record<string, any>;
}

function cooldownResetSeconds(data: Record<string, any>) {
  const direct = Number(data?.data?.reset_seconds ?? data?.reset_seconds);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const text = JSON.stringify(data);
  const minutes = text.match(/reset in (\d+) minutes?/i);
  if (minutes) return Number(minutes[1]) * 60;
  const seconds = text.match(/reset_seconds"?\s*:\s*"?(\d+)/i);
  return seconds ? Number(seconds[1]) : undefined;
}

export function detectCooldown(events: NormalizedEvent[]): Alert[] {
  const alerts: Alert[] = [];
  for (const e of events) {
    const text = JSON.stringify(e.data).toLowerCase();
    if (text.includes('model_cooldown') || text.includes('free model rate limit') || text.includes('429')) {
      const resetSeconds = cooldownResetSeconds(e.data);
      alerts.push({
        kind: 'cooldown',
        severity: 'warning',
        sessionId: e.sessionId,
        message: resetSeconds !== undefined ? `model cooldown or rate limit detected; reset in about ${Math.ceil(resetSeconds / 60)}m` : 'model cooldown or rate limit detected',
        evidence: { ...e.data, resetSeconds },
      });
    }
  }
  return alerts;
}

export function detectRepeatedErrors(events: NormalizedEvent[], threshold = 2): Alert[] {
  const counts = new Map<string, number>();
  for (const e of events) {
    if (e.type !== 'error') continue;
    const key = JSON.stringify(e.data).slice(0, 300);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].filter(([, n]) => n >= threshold).map(([key, n]) => ({ kind: 'repeated_error', severity: 'critical', message: `same error repeated ${n} times`, evidence: { key, count: n } }));
}

export function detectStall(events: NormalizedEvent[], nowMs = Date.now(), stallMs = 4 * 60_000): Alert[] {
  const last = events.at(-1);
  if (!last) return [];
  const age = nowMs - Date.parse(last.at);
  if (age < stallMs) return [];
  return [{ kind: 'stall', severity: 'warning', sessionId: last.sessionId, message: `no meaningful session event for ${Math.round(age / 60000)}m`, evidence: { lastType: last.type, lastAt: last.at, ageMs: age } }];
}

export function detectAlerts(events: NormalizedEvent[], nowMs = Date.now()): Alert[] {
  return [...detectCooldown(events), ...detectRepeatedErrors(events), ...detectStall(events, nowMs)];
}
