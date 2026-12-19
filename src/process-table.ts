import { execFile } from 'node:child_process';

export interface ProcessEntry {
  pid: number;
  ppid: number;
  rssBytes: number;
  cpuPct: number;
  lstart: string;
  command: string;
}

export interface ProcessSnapshot {
  at: number;
  entries: ProcessEntry[];
  byPid: Map<number, ProcessEntry>;
}

export function parsePsTable(output: string): ProcessEntry[] {
  const out: ProcessEntry[] = [];
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+([0-9]+(?:\.[0-9]+)?)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+?)\s*$/);
    if (!match) continue;
    out.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      rssBytes: Number(match[3]) * 1024,
      cpuPct: Number(match[4]),
      lstart: match[5],
      command: match[6],
    });
  }
  return out;
}

function snapshotFrom(entries: ProcessEntry[]): ProcessSnapshot {
  return { at: Date.now(), entries, byPid: new Map(entries.map((entry) => [entry.pid, entry])) };
}

let cached: ProcessSnapshot | null = null;
let inFlight: Promise<ProcessSnapshot> | null = null;

function emptySnapshot(): ProcessSnapshot {
  return { at: Date.now(), entries: [], byPid: new Map() };
}

export function getProcessSnapshot(opts: { maxAgeMs?: number; force?: boolean } = {}): Promise<ProcessSnapshot> {
  const maxAgeMs = opts.maxAgeMs ?? 4000;
  if (!opts.force && cached && Date.now() - cached.at < maxAgeMs) return Promise.resolve(cached);
  if (!opts.force && inFlight) return inFlight;
  const promise = new Promise<ProcessSnapshot>((resolve) => {
    execFile('ps', ['-ax', '-o', 'pid=,ppid=,rss=,%cpu=,lstart=,command='], { maxBuffer: 8 * 1024 * 1024, timeout: 4000 }, (error, stdout) => {
      if (error || typeof stdout !== 'string') {
        resolve(cached ?? emptySnapshot());
        return;
      }
      const snapshot = snapshotFrom(parsePsTable(stdout));
      cached = snapshot;
      resolve(snapshot);
    });
  });
  const tracked = promise.finally(() => {
    if (inFlight === tracked) inFlight = null;
  });
  inFlight = tracked;
  return tracked;
}

export function getCachedProcessSnapshot(): ProcessSnapshot | null {
  return cached;
}

export interface ProcessPidInfo {
  command: string;
  ppid: number;
}

const pidEntryCache = new Map<number, { at: number; entry: ProcessPidInfo | null }>();
const pidEntryInFlight = new Map<number, Promise<ProcessPidInfo | null>>();

// Per-pid fallback for when the full snapshot is missing or empty. Async execFile
// keeps the event loop free where the old execFileSync path stalled it.
export function processEntryForPid(pid: number, snapshot?: ProcessSnapshot | null, opts: { maxAgeMs?: number } = {}): Promise<ProcessPidInfo | null> {
  if (snapshot && snapshot.entries.length > 0) {
    const entry = snapshot.byPid.get(pid);
    return Promise.resolve(entry ? { command: entry.command, ppid: entry.ppid } : null);
  }
  const maxAgeMs = opts.maxAgeMs ?? 4000;
  const hit = pidEntryCache.get(pid);
  if (hit && Date.now() - hit.at < maxAgeMs) return Promise.resolve(hit.entry);
  const inflight = pidEntryInFlight.get(pid);
  if (inflight) return inflight;
  const promise = new Promise<ProcessPidInfo | null>((resolve) => {
    try {
      process.kill(pid, 0);
    } catch {
      pidEntryCache.set(pid, { at: Date.now(), entry: null });
      resolve(null);
      return;
    }
    execFile('ps', ['-p', String(pid), '-o', 'ppid=,command='], { encoding: 'utf8', timeout: 4000 }, (error, stdout) => {
      let entry: ProcessPidInfo | null = null;
      if (!error && typeof stdout === 'string') {
        const match = stdout.split('\n').map((line) => line.trim()).find(Boolean)?.match(/^(\d+)\s+(.+)$/);
        if (match) entry = { ppid: Number(match[1]), command: match[2] };
      }
      pidEntryCache.set(pid, { at: Date.now(), entry });
      resolve(entry);
    });
  });
  const tracked = promise.finally(() => {
    if (pidEntryInFlight.get(pid) === tracked) pidEntryInFlight.delete(pid);
  });
  pidEntryInFlight.set(pid, tracked);
  return tracked;
}

export function resetProcessSnapshotCache() {
  cached = null;
  inFlight = null;
  pidEntryCache.clear();
  pidEntryInFlight.clear();
}
