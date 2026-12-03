import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { findModelCatalogEntry, readModelCatalog, type ModelCatalogEntry } from './model-catalog.ts';

// Cost-guard policy: the single source of truth for what may burn money.
// Modes: off (no intervention), warn (detect + surface only),
// enforce (actively correct model/speed back to free-safe; throws if uncorrectable).

export type PolicyMode = 'off' | 'warn' | 'enforce';

export interface Policy {
  masterSwitch: boolean;
  mode: PolicyMode;
  allowedModels: string[];
  requireStandardSpeed: boolean;
}

export const DEFAULT_POLICY: Policy = {
  masterSwitch: true,
  mode: 'warn',
  allowedModels: ['swe-2-high'],
  requireStandardSpeed: true,
};

const configPath = join(homedir(), '.config', 'devinpp', 'config.json');

export function loadPolicy(): Policy {
  if (!existsSync(configPath)) return { ...DEFAULT_POLICY };
  try {
    const raw = JSON.parse(readFileSync(configPath, 'utf8'));
    return { ...DEFAULT_POLICY, ...raw?.costGuard };
  } catch {
    return { ...DEFAULT_POLICY };
  }
}

export function savePolicy(policy: Policy) {
  mkdirSync(join(homedir(), '.config', 'devinpp'), { recursive: true });
  const existing = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) : {};
  writeFileSync(configPath, JSON.stringify({ ...existing, costGuard: policy }, null, 2));
}

export interface PolicyVerdict {
  allowed: boolean;
  action: 'allow' | 'warn' | 'block';
  reasons: string[];
}

export function judgeModel(policy: Policy, model: string | undefined, speed: string | undefined): PolicyVerdict {
  if (!policy.masterSwitch || policy.mode === 'off') return { allowed: true, action: 'allow', reasons: [] };
  const reasons: string[] = [];
  if (model && !policy.allowedModels.includes(model)) reasons.push(`model ${model} is not in allowlist (${policy.allowedModels.join(', ')})`);
  if (policy.requireStandardSpeed && speed && speed !== 'standard') reasons.push(`speed ${speed} is billed faster-than-standard`);
  if (!reasons.length) return { allowed: true, action: 'allow', reasons };
  const blocking = policy.mode === 'enforce';
  return { allowed: !blocking, action: blocking ? 'block' : 'warn', reasons };
}

interface ConfigLike {
  configOptions?: { id?: string; currentValue?: string }[];
}

interface ConfigWriter {
  setConfigOption(sessionId: string, configId: string, value: string): Promise<any>;
}

export interface ApplyPolicyOptions {
  log?: (msg: string) => void;
  catalogEntries?: ModelCatalogEntry[];
  catalogBin?: string;
}

export async function applyPolicy(
  client: ConfigWriter,
  sessionId: string,
  session: ConfigLike,
  policy: Policy,
  opts: ApplyPolicyOptions = {},
): Promise<{ model?: string; speed?: string }> {
  const log = opts.log ?? console.error;
  if (!policy.masterSwitch || policy.mode === 'off') return {};
  let configOptions = session.configOptions ?? [];
  const current = (id: string) => configOptions.find((o) => o.id === id)?.currentValue;
  const before = { model: current('model'), speed: current('speed') };
  if (policy.mode === 'warn') {
    const verdict = judgeModel(policy, before.model, before.speed);
    if (!verdict.allowed || verdict.reasons.length) log(`cost-guard warn: ${verdict.reasons.join('; ')}`);
    return { model: before.model, speed: before.speed };
  }
  const entries = opts.catalogEntries ?? readModelCatalog({ bin: opts.catalogBin, maxAgeMs: 0 }).entries;
  if (!entries.length) throw new Error('cost-guard enforce: official model catalog unavailable');
  const freeModels = policy.allowedModels.flatMap((allowed) => {
    const entry = findModelCatalogEntry(entries, allowed);
    return entry?.free === true ? [entry.uid] : [];
  });
  if (!freeModels.length) throw new Error(`cost-guard enforce: no allowlisted model is currently official free (${policy.allowedModels.join(', ') || 'none'})`);
  const targetModel = freeModels[0];
  if (current('model') !== targetModel) {
    const res = await client.setConfigOption(sessionId, 'model', targetModel);
    configOptions = (res.configOptions ?? []) as NonNullable<ConfigLike['configOptions']>;
  }
  if (policy.requireStandardSpeed && current('speed') !== 'standard') {
    const res = await client.setConfigOption(sessionId, 'speed', 'standard');
    configOptions = (res.configOptions ?? []) as NonNullable<ConfigLike['configOptions']>;
  }
  const model = current('model');
  const speed = current('speed');
  if (!model || !freeModels.includes(model)) throw new Error(`cost-guard enforce: unable to verify free-safe model ${model ?? '(missing)'}`);
  if (policy.requireStandardSpeed && speed !== 'standard') throw new Error(`cost-guard enforce: unable to verify standard speed ${speed ?? '(missing)'}`);
  return { model, speed: speed ?? 'standard' };
}
