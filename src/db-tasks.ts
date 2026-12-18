import { Worker } from 'node:worker_threads';
import { statSync } from 'node:fs';

type PendingEntry = { resolve: (value: any) => void; reject: (error: Error) => void };

let worker: Worker | null = null;
let workerExited = false;
let nextRequestId = 1;
const pending = new Map<number, PendingEntry>();

function spawnWorker(): Worker {
  const instance = new Worker(new URL('./db-worker.ts', import.meta.url));
  instance.unref();
  instance.on('message', (message: { id: number; ok: boolean; result?: unknown; error?: string }) => {
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.ok) entry.resolve(message.result);
    else entry.reject(new Error(message.error ?? 'db worker task failed'));
  });
  instance.on('error', () => {
    workerExited = true;
    for (const [id, entry] of pending) {
      pending.delete(id);
      entry.reject(new Error('db worker crashed'));
    }
  });
  instance.on('exit', () => {
    workerExited = true;
    if (worker === instance) worker = null;
    for (const [id, entry] of pending) {
      pending.delete(id);
      entry.reject(new Error('db worker exited'));
    }
  });
  workerExited = false;
  worker = instance;
  return instance;
}

function ensureWorker(): Worker {
  if (worker && !workerExited) return worker;
  return spawnWorker();
}

export function runDbTask<T>(task: string, params: Record<string, unknown>): Promise<T> {
  const instance = ensureWorker();
  const id = nextRequestId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (value: any) => void, reject });
    try {
      instance.postMessage({ id, task, params });
    } catch (error) {
      pending.delete(id);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

export function terminateDbWorker() {
  const instance = worker;
  worker = null;
  if (instance) void instance.terminate();
  for (const [id, entry] of pending) {
    pending.delete(id);
    entry.reject(new Error('db worker terminated'));
  }
}

function fileSignature(paths: string[]) {
  return paths.map((path) => {
    try {
      const st = statSync(path);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return '0';
    }
  }).join('|');
}

interface CacheEntry {
  sig: string;
  at: number;
  value: unknown;
}

const taskCache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<unknown>>();

export async function cachedDbTask<T>(task: string, params: Record<string, unknown>, opts: { cacheKey: string; sigPaths: string[]; ttlMs?: number }): Promise<T> {
  const ttlMs = opts.ttlMs ?? 60_000;
  const key = `${task}:${opts.cacheKey}`;
  const sig = fileSignature(opts.sigPaths);
  const now = Date.now();
  const cached = taskCache.get(key);
  const fresh = cached && cached.sig === sig && now - cached.at < ttlMs;
  if (fresh) return cached.value as T;
  let refresh = inflight.get(key) as Promise<T> | undefined;
  if (!refresh) {
    const base = runDbTask<T>(task, params).then((value) => {
      taskCache.set(key, { sig: fileSignature(opts.sigPaths), at: Date.now(), value });
      return value;
    });
    const tracked = base.finally(() => {
      if (inflight.get(key) === tracked) inflight.delete(key);
    });
    refresh = tracked;
    inflight.set(key, tracked);
  }
  if (cached) {
    refresh.catch(() => {});
    return cached.value as T;
  }
  return refresh;
}

export function resetDbTaskCache() {
  taskCache.clear();
}
