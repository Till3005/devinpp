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

export function resetProcessSnapshotCache() {
  cached = null;
  inFlight = null;
}
