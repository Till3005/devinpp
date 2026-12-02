import type { NormalizedEvent } from './events.ts';
import { stoppedStats, usageFrom } from './events.ts';

export interface UsageAggregation {
  input: number;
  output: number;
  cache: number;
  turns: number;
  incompleteCoverage: boolean;
  duplicateStopsIgnored: number;
  ttftMs: number | null;
  tps: number | null;
  avgTps: number | null;
  model: string | null;
  ctxUsed: number;
  ctxSize: number | null;
  cost: { acu: number; credit: number } | null;
  days: Record<string, { turns: number; input: number; output: number; cache: number; acu: number | null }>;
}

function eventCost(data: any) {
  const meta = data?._meta ?? {};
  const acu = data?.['cognition.ai/totalAcuCost'] ?? meta['cognition.ai/totalAcuCost'] ?? data?.totalAcuCost;
  const credit = data?.['cognition.ai/totalCreditCost'] ?? meta['cognition.ai/totalCreditCost'] ?? data?.totalCreditCost;
  return acu !== undefined || credit !== undefined ? { acu: Number(acu ?? 0), credit: Number(credit ?? 0) } : null;
}

export function aggregateUsageEvents(events: NormalizedEvent[]): UsageAggregation {
  const seenStops = new Set<string>();
  const stops: Array<ReturnType<typeof stoppedStats> & { at: string }> = [];
  let duplicateStopsIgnored = 0;
  for (const event of events) {
    if (event.type !== 'agent_stopped') continue;
    const stop = stoppedStats(event);
    const key = stop.requestId ?? JSON.stringify([stop.inputTokens, stop.outputTokens, stop.ttftMs, stop.totalTimeMs, stop.modelLabel, stop.cause]);
    if (seenStops.has(key)) {
      duplicateStopsIgnored += 1;
      continue;
    }
    seenStops.add(key);
    stops.push({ ...stop, at: event.at });
  }

  const usages = events.filter((e) => e.type === 'usage').map(usageFrom);
  const lastUsage = usages.at(-1);
  const lastStop = stops.at(-1);
  const days: UsageAggregation['days'] = {};
  for (const stop of stops) {
    const day = stop.at.slice(0, 10);
    if (!day) continue;
    days[day] ??= { turns: 0, input: 0, output: 0, cache: 0, acu: null };
    days[day].turns += 1;
    days[day].input += Number(stop.inputTokens ?? 0);
    days[day].output += Number(stop.outputTokens ?? 0);
    days[day].cache += Number(stop.cachedInputTokens ?? 0);
  }

  let cost: { acu: number; credit: number } | null = null;
  for (let i = events.length - 1; i >= 0; i--) {
    cost = eventCost(events[i].data);
    if (cost) break;
  }

  const tpsStops = stops.filter((s) => Number(s.tokensPerSec) > 0);
  const weightedOutput = tpsStops.reduce((n, s) => n + Number(s.outputTokens ?? 0), 0);
  const weightedSeconds = tpsStops.reduce((n, s) => n + (Number(s.outputTokens ?? 0) / Number(s.tokensPerSec)), 0);
  const avgTps = weightedSeconds > 0 && weightedOutput > 0
    ? weightedOutput / weightedSeconds
    : tpsStops.length
      ? tpsStops.reduce((n, s) => n + Number(s.tokensPerSec), 0) / tpsStops.length
      : null;
  return {
    input: stops.reduce((n, s) => n + Number(s.inputTokens ?? 0), 0),
    output: stops.reduce((n, s) => n + Number(s.outputTokens ?? 0), 0),
    cache: stops.reduce((n, s) => n + Number(s.cachedInputTokens ?? 0), 0),
    turns: stops.length,
    incompleteCoverage: events.length > 0 && stops.length === 0,
    duplicateStopsIgnored,
    ttftMs: lastStop?.ttftMs ?? null,
    tps: lastStop?.tokensPerSec ?? null,
    avgTps,
    model: lastStop?.modelLabel ?? null,
    ctxUsed: lastUsage?.used ?? 0,
    ctxSize: lastUsage?.size ?? null,
    cost,
    days,
  };
}

export function mergeDailyUsage(sessions: Array<{ days: UsageAggregation['days'] }>) {
  const merged: UsageAggregation['days'] = {};
  for (const session of sessions) {
    for (const [day, row] of Object.entries(session.days)) {
      merged[day] ??= { turns: 0, input: 0, output: 0, cache: 0, acu: null };
      merged[day].turns += row.turns;
      merged[day].input += row.input;
      merged[day].output += row.output;
      merged[day].cache += row.cache;
    }
  }
  return Object.fromEntries(Object.entries(merged).sort(([a], [b]) => a.localeCompare(b)));
}
