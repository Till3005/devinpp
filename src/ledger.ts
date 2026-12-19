import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { normalizeRpcLine, stoppedStats, usageFrom, type NormalizedEvent } from './events.ts';
import { detectAlerts } from './detectors.ts';
import { aggregateUsageEvents, aggregateUsageEventsByModel, aggregateUsageStopsByModel, usageStops } from './usage.ts';

export function appendEvent(path: string, event: NormalizedEvent) {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(event) + '\n');
}

function parseEventLine(line: string) {
  if (!line.trim()) return null;
  try {
    const obj = JSON.parse(line);
    if (obj.type && obj.data) return obj as NormalizedEvent;
  } catch {}
  return normalizeRpcLine(line);
}

function parseAppendedLines(buf: Buffer, events: NormalizedEvent[]) {
  let start = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] !== 10) continue;
    const event = parseEventLine(buf.subarray(start, i).toString('utf8'));
    if (event) events.push(event);
    start = i + 1;
  }
  return buf.subarray(start);
}

interface LedgerReadCache {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  tail: Buffer;
  tailEvent: NormalizedEvent | null;
  events: NormalizedEvent[];
}

const LEDGER_CACHE_MAX_BYTES = 8 * 1024 * 1024;
const ledgerReadCache = new Map<string, LedgerReadCache>();
let ledgerReadCacheBytes = 0;

function pruneLedgerReadCache() {
  for (const [path, cached] of ledgerReadCache) {
    if (ledgerReadCacheBytes <= LEDGER_CACHE_MAX_BYTES) break;
    ledgerReadCacheBytes -= cached.size;
    ledgerReadCache.delete(path);
  }
}

function storeLedgerReadCache(path: string, entry: LedgerReadCache) {
  const previous = ledgerReadCache.get(path);
  if (previous) ledgerReadCacheBytes -= previous.size;
  ledgerReadCache.delete(path);
  if (entry.size > LEDGER_CACHE_MAX_BYTES) return;
  ledgerReadCache.set(path, entry);
  ledgerReadCacheBytes += entry.size;
  pruneLedgerReadCache();
}

function cachedEvents(cached: LedgerReadCache) {
  return cached.tailEvent ? [...cached.events, cached.tailEvent] : [...cached.events];
}

function tailEventFor(tail: Buffer) {
  return tail.length ? parseEventLine(tail.toString('utf8')) : null;
}

export function readEvents(path: string): NormalizedEvent[] {
  const stat = statSync(path);
  const cached = ledgerReadCache.get(path);
  if (cached && cached.dev === stat.dev && cached.ino === stat.ino && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return cachedEvents(cached);
  }

  if (cached && cached.dev === stat.dev && cached.ino === stat.ino && stat.size >= cached.size) {
    const length = stat.size - cached.size;
    if (length === 0) {
      cached.mtimeMs = stat.mtimeMs;
      return cachedEvents(cached);
    }
    const chunk = Buffer.alloc(length);
    const fd = openSync(path, 'r');
    try {
      let read = 0;
      while (read < length) {
        const n = readSync(fd, chunk, read, length - read, cached.size + read);
        if (n === 0) throw new Error('ledger changed while reading');
        read += n;
      }
    } finally {
      closeSync(fd);
    }
    cached.tail = parseAppendedLines(Buffer.concat([cached.tail, chunk]), cached.events);
    cached.tailEvent = tailEventFor(cached.tail);
    ledgerReadCacheBytes += stat.size - cached.size;
    cached.size = stat.size;
    cached.mtimeMs = stat.mtimeMs;
    if (cached.size > LEDGER_CACHE_MAX_BYTES) {
      ledgerReadCacheBytes -= cached.size;
      ledgerReadCache.delete(path);
    } else {
      pruneLedgerReadCache();
    }
    return cachedEvents(cached);
  }

  const buf = readFileSync(path);
  const events: NormalizedEvent[] = [];
  const tail = parseAppendedLines(buf, events);
  const tailEvent = tailEventFor(tail);
  storeLedgerReadCache(path, { dev: stat.dev, ino: stat.ino, size: buf.length, mtimeMs: stat.mtimeMs, tail, tailEvent, events });
  return tailEvent ? [...events, tailEvent] : [...events];
}

export function replayTranscript(path: string): NormalizedEvent[] {
  return readFileSync(path, 'utf8').split('\n').map((line) => normalizeRpcLine(line.replace(/^<-?\s*/, ''))).filter((e): e is NormalizedEvent => Boolean(e));
}

function costFrom(events: NormalizedEvent[]) {
  for (let i = events.length - 1; i >= 0; i--) {
    const d: any = events[i].data;
    const acu = d?.['cognition.ai/totalAcuCost'] ?? d?._meta?.['cognition.ai/totalAcuCost'] ?? d?.totalAcuCost;
    const credit = d?.['cognition.ai/totalCreditCost'] ?? d?._meta?.['cognition.ai/totalCreditCost'] ?? d?.totalCreditCost;
    if (acu !== undefined || credit !== undefined) return { acu: acu ?? 0, credit: credit ?? 0 };
  }
  return null;
}

export function summarizeData(events: NormalizedEvent[]) {
  const usages = events.filter((e) => e.type === 'usage').map(usageFrom);
  const stops = events.filter((e) => e.type === 'agent_stopped').map(stoppedStats);
  const lastUsage = usages.at(-1);
  const lastStop = stops.at(-1);
  const compactionEvent = events.filter((e) => e.method === '_cognition.ai/compaction').at(-1);
  const compactionStatus = compactionEvent?.data && typeof compactionEvent.data === 'object' ? String((compactionEvent.data as any).status ?? '') : '';
  return {
    events: events.length,
    compaction: compactionEvent ? { lastResult: compactionStatus || undefined, lastAttemptAt: compactionEvent.at } : undefined,
    ctx: lastUsage ? { used: lastUsage.used, size: lastUsage.size, input: lastUsage.inputTokens, output: lastUsage.outputTokens, cache: lastUsage.cachedReadTokens ?? lastStop?.cachedInputTokens ?? 0 } : null,
    turn: lastStop ? { model: lastStop.modelLabel, ttftMs: lastStop.ttftMs, tps: lastStop.tokensPerSec, cause: lastStop.cause } : null,
    alerts: detectAlerts(events).map((a) => ({ severity: a.severity, kind: a.kind, message: a.message, at: a.at, resetSeconds: a.evidence?.resetSeconds })),
    cost: costFrom(events),
    lastAt: events.at(-1)?.at ?? null,
  };
}

export interface LedgerComputedSummary {
  key: string;
  summary: ReturnType<typeof summarizeData>;
  usage: ReturnType<typeof aggregateUsageEvents>;
  usageByModel: ReturnType<typeof aggregateUsageEventsByModel>;
  usageStopRows: ReturnType<typeof usageStops>['stops'];
}

function ledgerVersionKey(stat: NonNullable<ReturnType<typeof statSync>>) {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

// Uncached by design: callers layer staleness handling (cachedDbTask in serve.ts,
// in-worker caches) on top. The stat-retry loop avoids caching a torn read.
export function computeLedgerSummary(path: string): LedgerComputedSummary {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const key = ledgerVersionKey(statSync(path));
    const events = readEvents(path);
    if (ledgerVersionKey(statSync(path)) !== key) continue;
    const usageStopRows = usageStops(events).stops;
    return { key, summary: summarizeData(events), usage: aggregateUsageEvents(events), usageByModel: aggregateUsageStopsByModel(usageStopRows), usageStopRows };
  }
  const events = readEvents(path);
  const usageStopRows = usageStops(events).stops;
  return { key: 'uncached', summary: summarizeData(events), usage: aggregateUsageEvents(events), usageByModel: aggregateUsageStopsByModel(usageStopRows), usageStopRows };
}
