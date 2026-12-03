import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { normalizeRpcLine, type NormalizedEvent } from './events.ts';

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
