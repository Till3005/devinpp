import { execFile, spawnSync } from 'node:child_process';
import { devinBinary } from './plugins.ts';

export interface ModelCatalogEntry {
  uid: string;
  label: string;
  contextTokens: number | null;
  free: boolean;
  familyLabel?: string;
  costTier?: string | null;
  costSummary?: string | null;
  maxOutputTokens?: number | null;
  isNew?: boolean;
  isBeta?: boolean;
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

export function parseModelCatalogJson(text: string): ModelCatalogEntry[] {
  let parsed: any;
  try { parsed = JSON.parse(text); } catch { return []; }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.families)) return [];
  const entries: ModelCatalogEntry[] = [];
  for (const family of parsed.families) {
    if (!family || typeof family !== 'object' || !Array.isArray(family.variants)) continue;
    for (const variant of family.variants) {
      if (!variant || typeof variant !== 'object' || typeof variant.model_uid !== 'string' || typeof variant.label !== 'string') continue;
      entries.push({
        uid: variant.model_uid,
        label: variant.label,
        contextTokens: typeof variant.max_context_tokens === 'number' && Number.isFinite(variant.max_context_tokens) ? variant.max_context_tokens : null,
        free: typeof variant.cost_tier === 'string' && variant.cost_tier.trim().toLowerCase() === 'free',
        ...(typeof family.family_label === 'string' ? { familyLabel: family.family_label } : {}),
        costTier: typeof variant.cost_tier === 'string' ? variant.cost_tier : null,
        costSummary: typeof variant.cost_summary === 'string' ? variant.cost_summary : null,
        maxOutputTokens: typeof variant.max_output_tokens === 'number' && Number.isFinite(variant.max_output_tokens) ? variant.max_output_tokens : null,
        isNew: variant.is_new === true,
        isBeta: variant.is_beta === true,
      });
    }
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
  const jsonRes = spawnSync(source, ['models', 'list', '--format', 'json'], { encoding: 'utf8', timeout: 10_000 });
  if (jsonRes.status === 0) {
    const jsonEntries = parseModelCatalogJson(jsonRes.stdout);
    if (jsonEntries.length) {
      const catalog = { entries: jsonEntries, fetchedAt: new Date(nowMs).toISOString(), source };
      catalogCache.set(source, catalog);
      return catalog;
    }
  }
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

function execFileText(file: string, args: string[]): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { encoding: 'utf8', timeout: 10_000 }, (error, stdout, stderr) => {
      resolve({
        status: error ? (typeof (error as { code?: number }).code === 'number' ? (error as { code?: number }).code! : 1) : 0,
        stdout: typeof stdout === 'string' ? stdout : '',
        stderr: typeof stderr === 'string' ? stderr : '',
      });
    });
  });
}

const catalogInFlight = new Map<string, Promise<ModelCatalog>>();

export function readModelCatalogAsync(opts: { bin?: string; maxAgeMs?: number; nowMs?: number } = {}): Promise<ModelCatalog> {
  const nowMs = opts.nowMs ?? Date.now();
  const maxAgeMs = opts.maxAgeMs ?? 60 * 60 * 1000;
  let source: string;
  try {
    source = opts.bin ?? devinBinary();
  } catch (error) {
    source = opts.bin ?? 'devin';
    const failure = { entries: [], fetchedAt: new Date(nowMs).toISOString(), source, error: error instanceof Error ? error.message : String(error) };
    catalogCache.set(source, failure);
    return Promise.resolve(failure);
  }
  const cached = catalogCache.get(source);
  if (cached && nowMs - Date.parse(cached.fetchedAt) < maxAgeMs) return Promise.resolve(cached);
  const existing = catalogInFlight.get(source);
  if (existing) return existing;
  const promise = (async (): Promise<ModelCatalog> => {
    const jsonRes = await execFileText(source, ['models', 'list', '--format', 'json']);
    if (jsonRes.status === 0) {
      const jsonEntries = parseModelCatalogJson(jsonRes.stdout);
      if (jsonEntries.length) {
        const catalog = { entries: jsonEntries, fetchedAt: new Date(Date.now()).toISOString(), source };
        catalogCache.set(source, catalog);
        return catalog;
      }
    }
    const res = await execFileText(source, ['models', 'list']);
    if (res.status !== 0) {
      const error = (res.stderr || res.stdout || 'devin models list failed').trim().slice(0, 300);
      const failure = { entries: [], fetchedAt: new Date(Date.now()).toISOString(), source, error };
      catalogCache.set(source, failure);
      return failure;
    }
    const entries = parseModelCatalog(res.stdout);
    const catalog = { entries, fetchedAt: new Date(Date.now()).toISOString(), source, ...(entries.length ? {} : { error: 'no models parsed from devin models list' }) };
    catalogCache.set(source, catalog);
    return catalog;
  })();
  const tracked = promise.finally(() => {
    if (catalogInFlight.get(source) === tracked) catalogInFlight.delete(source);
  });
  catalogInFlight.set(source, tracked);
  return tracked;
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
