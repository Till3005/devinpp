import { spawnSync } from 'node:child_process';
import { devinBinary } from './plugins.ts';

export interface ModelCatalogEntry {
  uid: string;
  label: string;
  contextTokens: number | null;
  free: boolean;
}

export interface ModelCatalog {
  entries: ModelCatalogEntry[];
  fetchedAt: string;
  source: string;
  error?: string;
}

function parseContextTokens(text: string) {
  const match = text.match(/([0-9]+(?:\.[0-9]+)?)([KM]) context/i);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  return Math.round(value * (match[2].toUpperCase() === 'M' ? 1_000_000 : 1_000));
}

export function parseModelCatalog(text: string): ModelCatalogEntry[] {
  const entries: ModelCatalogEntry[] = [];
  for (const line of text.split('\n')) {
    const familyMatch = line.match(/^([^\s].*)\(([a-z0-9][a-z0-9.-]*)\)\s*$/i);
    if (familyMatch) continue;
    if (/^\s+aliases:\s*/i.test(line)) continue;
    const modelMatch = line.match(/^\s{2}([a-z0-9][a-z0-9-]*)\s{2,}(.+?)\s{2,}\[([^\]]+)\]\s*$/i);
    if (!modelMatch) continue;
    entries.push({
      uid: modelMatch[1],
      label: modelMatch[2].trim(),
      contextTokens: parseContextTokens(modelMatch[3]),
      free: /(?:^|,)\s*Free\s*(?:,|$)/i.test(modelMatch[3]),
    });
  }
  return entries;
}

const catalogCache = new Map<string, ModelCatalog>();

export function readModelCatalog(opts: { bin?: string; maxAgeMs?: number; nowMs?: number } = {}): ModelCatalog {
  const nowMs = opts.nowMs ?? Date.now();
  const maxAgeMs = opts.maxAgeMs ?? 60 * 60 * 1000;
  let source: string;
  try {
    source = opts.bin ?? devinBinary();
  } catch (error) {
    source = opts.bin ?? 'devin';
    const failure = { entries: [], fetchedAt: new Date(nowMs).toISOString(), source, error: error instanceof Error ? error.message : String(error) };
    catalogCache.set(source, failure);
    return failure;
  }
  const cached = catalogCache.get(source);
  if (cached && nowMs - Date.parse(cached.fetchedAt) < maxAgeMs) return cached;
  const res = spawnSync(source, ['models', 'list'], { encoding: 'utf8', timeout: 10_000 });
  if (res.status !== 0) {
    const error = (res.stderr || res.stdout || res.error?.message || 'devin models list failed').trim().slice(0, 300);
    const failure = { entries: [], fetchedAt: new Date(nowMs).toISOString(), source, error };
    catalogCache.set(source, failure);
    return failure;
  }
  const entries = parseModelCatalog(res.stdout);
  const catalog = { entries, fetchedAt: new Date(nowMs).toISOString(), source, ...(entries.length ? {} : { error: 'no models parsed from devin models list' }) };
  catalogCache.set(source, catalog);
  return catalog;
}

function modelKey(value: unknown) {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function findModelCatalogEntry(entries: ModelCatalogEntry[], model: unknown) {
  const key = modelKey(model);
  if (!key) return null;
  return entries.find((entry) => modelKey(entry.uid) === key || modelKey(entry.label) === key) ?? null;
}

export function officialModelFree(entries: ModelCatalogEntry[], model: unknown) {
  const entry = findModelCatalogEntry(entries, model);
  return entry ? entry.free : null;
}
