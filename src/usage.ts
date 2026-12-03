import type { NormalizedEvent } from './events.ts';
import { stoppedStats, usageFrom } from './events.ts';
import { detectCooldown } from './detectors.ts';

export interface ContextHealth {
  compactionStarted: number;
  compactionCompleted: number;
  compactionFailed: number;
  lastCompactionStatus: string | null;
  lastCompactionAt: string | null;
  latestCtxUsed: number;
  latestCtxPct: number | null;
  maxCtxUsed: number;
  maxCtxPct: number | null;
  preCompactionTokens: number | null;
  postCompactionTokens: number | null;
  reclaimedTokens: number | null;
  reclaimedPct: number | null;
  postCompactionCompleteTurns: number;
  postCompactionOutputTokens: number;
  cooldownEvents: number;
}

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
  context: ContextHealth;
  days: Record<string, { turns: number; input: number; output: number; cache: number; acu: number | null }>;
}

function eventCost(data: any) {
  const meta = data?._meta ?? {};
  const acu = data?.['cognition.ai/totalAcuCost'] ?? meta['cognition.ai/totalAcuCost'] ?? data?.totalAcuCost;
  const credit = data?.['cognition.ai/totalCreditCost'] ?? meta['cognition.ai/totalCreditCost'] ?? data?.totalCreditCost;
  return acu !== undefined || credit !== undefined ? { acu: Number(acu ?? 0), credit: Number(credit ?? 0) } : null;
}

export function usageStops(events: NormalizedEvent[]) {
  const seenStops = new Set<string>();
  const stops: Array<ReturnType<typeof stoppedStats> & { at: string }> = [];
  let duplicateStopsIgnored = 0;
  for (const event of events) {
    if (event.type !== 'agent_stopped') continue;
    const stop = stoppedStats(event);
    if (stop.cause === 'shutdown') continue;
    const key = stop.requestId ?? JSON.stringify([stop.inputTokens, stop.outputTokens, stop.ttftMs, stop.totalTimeMs, stop.modelLabel, stop.cause]);
    if (seenStops.has(key)) {
      duplicateStopsIgnored += 1;
      continue;
    }
    seenStops.add(key);
    stops.push({ ...stop, at: event.at });
  }
  return { stops, duplicateStopsIgnored };
}

export function aggregateUsageStopsByModel(stops: ReturnType<typeof usageStops>['stops'], sinceMs?: number) {
  const rows = new Map<string, { model: string; turns: number; input: number; output: number; cache: number }>();
  for (const stop of stops) {
    const atMs = Date.parse(stop.at);
    if (sinceMs != null && (!Number.isFinite(atMs) || atMs < sinceMs)) continue;
    const key = stop.modelLabel ?? 'unknown';
    const row = rows.get(key) ?? { model: key, turns: 0, input: 0, output: 0, cache: 0 };
    row.turns += Math.max(1, Number(stop.agentMessages ?? 1));
    row.input += Number(stop.inputTokens ?? 0);
    row.output += Number(stop.outputTokens ?? 0);
    row.cache += Number(stop.cachedInputTokens ?? 0);
    rows.set(key, row);
  }
  return [...rows.values()];
}

export function aggregateUsageEventsByModel(events: NormalizedEvent[], sinceMs?: number) {
  return aggregateUsageStopsByModel(usageStops(events).stops, sinceMs);
}

export function aggregateUsageEvents(events: NormalizedEvent[]): UsageAggregation {
  const { stops, duplicateStopsIgnored } = usageStops(events);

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

  const usageEvents = events.filter((e) => e.type === 'usage').map((e) => ({ at: e.at, ...usageFrom(e) }));
  const latestCtxUsed = Number(lastUsage?.used ?? 0);
  const latestCtxSize = Number(lastUsage?.size ?? 0);
  const maxUsage = usageEvents.reduce((best, u) => Number(u.used) > Number(best?.used ?? -1) ? u : best, null as any);
  const compactionEvents = events.filter((e) => e.method === '_cognition.ai/compaction');
  const statusOf = (e: NormalizedEvent) => String((e.data as any)?.status ?? '');
  const lastCompaction = compactionEvents.at(-1);
  let lastPreCompactionTokens: number | null = null;
  let lastPostCompactionTokens: number | null = null;
  let reclaimedTotal = 0;
  let reclaimedBeforeTotal = 0;
  let reclaimedSamples = 0;
  for (let i = 0; i < events.length; i++) {
    if (events[i].method !== '_cognition.ai/compaction' || statusOf(events[i]) !== 'started') continue;
    const before = [...events.slice(0, i)].reverse().find((e) => e.type === 'usage');
    const endIndex = events.findIndex((e, j) => j > i && e.method === '_cognition.ai/compaction' && ['completed', 'failed'].includes(statusOf(e)));
    if (endIndex < 0 || statusOf(events[endIndex]) !== 'completed' || !before) continue;
    const after = events.slice(endIndex + 1).find((e) => e.type === 'usage' && Number(usageFrom(e).used) > 0);
    const beforeUsage = usageFrom(before);
    const afterUsage = after ? usageFrom(after) : null;
    lastPreCompactionTokens = Number(beforeUsage.used);
    lastPostCompactionTokens = afterUsage ? Number(afterUsage.used) : null;
    if (afterUsage && Number(beforeUsage.used) > Number(afterUsage.used)) {
      reclaimedTotal += Number(beforeUsage.used) - Number(afterUsage.used);
      reclaimedBeforeTotal += Number(beforeUsage.used);
      reclaimedSamples += 1;
    }
  }
  const lastCompletedCompactionAt = compactionEvents.filter((e) => statusOf(e) === 'completed').at(-1)?.at;
  const cooldownEvents = new Set(detectCooldown(events).map((a) => `${a.at ?? ''}|${a.message}|${a.evidence?.resetSeconds ?? ''}`)).size;
  const context: ContextHealth = {
    compactionStarted: compactionEvents.filter((e) => statusOf(e) === 'started').length,
    compactionCompleted: compactionEvents.filter((e) => statusOf(e) === 'completed').length,
    compactionFailed: compactionEvents.filter((e) => statusOf(e) === 'failed').length,
    lastCompactionStatus: lastCompaction ? statusOf(lastCompaction) || null : null,
    lastCompactionAt: lastCompaction?.at ?? null,
    latestCtxUsed,
    latestCtxPct: latestCtxSize > 0 ? (latestCtxUsed / latestCtxSize) * 100 : null,
    maxCtxUsed: Number(maxUsage?.used ?? 0),
    maxCtxPct: maxUsage && Number(maxUsage.size) > 0 ? (Number(maxUsage.used) / Number(maxUsage.size)) * 100 : null,
    preCompactionTokens: lastPreCompactionTokens,
    postCompactionTokens: lastPostCompactionTokens,
    reclaimedTokens: reclaimedSamples ? reclaimedTotal : null,
    reclaimedPct: reclaimedBeforeTotal > 0 ? (reclaimedTotal / reclaimedBeforeTotal) * 100 : null,
    postCompactionCompleteTurns: lastCompletedCompactionAt ? stops.filter((s) => s.at > lastCompletedCompactionAt && s.cause === 'complete').length : 0,
    postCompactionOutputTokens: lastCompletedCompactionAt ? stops.filter((s) => s.at > lastCompletedCompactionAt && s.cause === 'complete').reduce((n, s) => n + Number(s.outputTokens ?? 0), 0) : 0,
    cooldownEvents,
  };
  const tpsStops = stops.filter((s) => Number(s.tokensPerSec) > 0);
  const weightedOutput = tpsStops.reduce((n, s) => n + Number(s.streamOutputTokens ?? s.outputTokens ?? 0), 0);
  const weightedSeconds = tpsStops.reduce((n, s) => n + (Number(s.streamOutputTokens ?? s.outputTokens ?? 0) / Number(s.tokensPerSec)), 0);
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
    context,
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
