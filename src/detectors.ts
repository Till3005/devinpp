import type { NormalizedEvent } from './events.ts';
import { parseResetAtFromText } from './reset-time.ts';

export interface Alert {
  kind: 'cooldown' | 'repeated_error';
  severity: 'info' | 'warning' | 'critical';
  message: string;
  sessionId?: string;
  evidence: Record<string, any>;
  at?: string;
}

function cooldownResetSeconds(data: Record<string, any>, at?: string) {
  const direct = Number(data?.data?.reset_seconds ?? data?.reset_seconds);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const text = JSON.stringify(data);
  const secondsField = text.match(/reset_seconds"?\s*:\s*"?(\d+)/i);
  if (secondsField) return Number(secondsField[1]);
  const nowMs = Date.parse(at ?? '') || Date.now();
  const resetAt = parseResetAtFromText(text, nowMs);
  if (!resetAt) return undefined;
  return Math.max(1, Math.ceil((Date.parse(resetAt) - nowMs) / 1000));
}

function cooldownSignalText(value: any): string {
  const parts: string[] = [];
  const visit = (node: any) => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (!node || typeof node !== 'object') return;
    for (const [key, child] of Object.entries(node)) {
      if ((key === 'message' || key === 'code') && ['string', 'number'].includes(typeof child)) parts.push(String(child));
      else visit(child);
    }
  };
  visit(value);
  return parts.join(' ').toLowerCase();
}

export function detectCooldown(events: NormalizedEvent[]): Alert[] {
  const alerts: Alert[] = [];
  for (const e of events) {
    const text = cooldownSignalText(e.data);
    if (text.includes('model_cooldown') || text.includes('free model rate limit') || text.includes('429')) {
      const resetSeconds = cooldownResetSeconds(e.data, e.at);
      alerts.push({
        kind: 'cooldown',
        severity: 'warning',
        sessionId: e.sessionId,
        at: e.at,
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

export function detectAlerts(events: NormalizedEvent[]): Alert[] {
  return [...detectCooldown(events), ...detectRepeatedErrors(events)];
}
