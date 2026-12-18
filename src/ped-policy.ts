import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export type SafetyShieldMode = 'off' | 'warn' | 'protect';
export type DoomLoopMode = 'off' | 'warn' | 'intervene';

export interface FinishGateRule {
  id: string;
  scope: 'session' | 'cwd';
  target: string;
  command: string;
  maxLoops: number;
  timeoutSec: number;
  enabled: boolean;
  updatedAt: string;
}

export interface PedPolicy {
  continuityCapsule: boolean;
  safetyShield: SafetyShieldMode;
  doomLoop: DoomLoopMode;
  doomLoopRepeatThreshold: number;
  doomLoopEditChurnThreshold: number;
  refusalFallback: string[];
  finishGates: FinishGateRule[];
}

export const DEFAULT_PED_POLICY: PedPolicy = {
  continuityCapsule: true,
  safetyShield: 'protect',
  doomLoop: 'intervene',
  doomLoopRepeatThreshold: 3,
  doomLoopEditChurnThreshold: 5,
  refusalFallback: [],
  finishGates: [],
};

export function pedConfigPath(): string {
  return process.env.DEVINPP_CONFIG_PATH ?? join(homedir(), '.config', 'devinpp', 'config.json');
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function cleanString(value: unknown, maxChars: number): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, maxChars) : null;
}

export function normalizeFinishGateTarget(target: string): string {
  const clean = String(target ?? '').trim();
  if (clean.length > 1) return clean.replace(/\/+$/g, '') || '/';
  return clean || '/';
}

function sanitizeStringList(value: unknown, maxEntries: number, maxChars: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    const clean = cleanString(entry, maxChars);
    if (clean && !out.includes(clean)) out.push(clean);
    if (out.length >= maxEntries) break;
  }
  return out;
}

function sanitizeFinishGate(raw: any): FinishGateRule | null {
  const scope = raw?.scope === 'session' || raw?.scope === 'cwd' ? raw.scope : null;
  const target = cleanString(raw?.target, 500);
  const command = typeof raw?.command === 'string' ? raw.command.trim().slice(0, 500) : '';
  if (!scope || !target || !command) return null;
  const cleanTarget = scope === 'cwd' ? normalizeFinishGateTarget(target) : target;
  return {
    id: `${scope}:${cleanTarget}`,
    scope,
    target: cleanTarget,
    command,
    maxLoops: clampInt(raw.maxLoops, 1, 10, 3),
    timeoutSec: clampInt(raw.timeoutSec, 5, 180, 30),
    enabled: raw.enabled !== false,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : new Date().toISOString(),
  };
}

function sanitizePolicy(raw: any): PedPolicy {
  const finishGates: FinishGateRule[] = [];
  for (const entry of Array.isArray(raw?.finishGates) ? raw.finishGates : []) {
    const gate = sanitizeFinishGate(entry);
    if (!gate) continue;
    const existing = finishGates.findIndex((item) => item.id === gate.id);
    if (existing >= 0) finishGates[existing] = gate;
    else finishGates.push(gate);
  }
  return {
    continuityCapsule: raw?.continuityCapsule !== false,
    safetyShield: ['off', 'warn', 'protect'].includes(raw?.safetyShield) ? raw.safetyShield : DEFAULT_PED_POLICY.safetyShield,
    doomLoop: ['off', 'warn', 'intervene'].includes(raw?.doomLoop) ? raw.doomLoop : DEFAULT_PED_POLICY.doomLoop,
    doomLoopRepeatThreshold: clampInt(raw?.doomLoopRepeatThreshold, 2, 8, DEFAULT_PED_POLICY.doomLoopRepeatThreshold),
    doomLoopEditChurnThreshold: clampInt(raw?.doomLoopEditChurnThreshold, 3, 12, DEFAULT_PED_POLICY.doomLoopEditChurnThreshold),
    refusalFallback: sanitizeStringList(raw?.refusalFallback, 8, 500),
    finishGates,
  };
}

function readConfig(configPath: string): any {
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function atomicWriteJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  renameSync(tmp, path);
}

export function loadPedPolicy(configPath = pedConfigPath()): PedPolicy {
  return sanitizePolicy({ ...DEFAULT_PED_POLICY, ...(readConfig(configPath)?.ped ?? {}) });
}

export function savePedPolicy(patch: Partial<PedPolicy>, configPath = pedConfigPath()): PedPolicy {
  const existing = readConfig(configPath);
  const current = loadPedPolicy(configPath);
  const next = sanitizePolicy({ ...current, ...patch });
  atomicWriteJson(configPath, { ...existing, ped: next });
  return next;
}

export function upsertFinishGate(input: { scope: 'session' | 'cwd'; target: string; command: string; maxLoops?: number; timeoutSec?: number; enabled?: boolean }, configPath = pedConfigPath()): FinishGateRule {
  const target = input.scope === 'cwd' ? normalizeFinishGateTarget(input.target) : String(input.target ?? '').trim();
  const gate = sanitizeFinishGate({
    id: `${input.scope}:${target}`,
    scope: input.scope,
    target,
    command: input.command,
    maxLoops: input.maxLoops ?? 3,
    timeoutSec: input.timeoutSec ?? 30,
    enabled: input.enabled !== false,
    updatedAt: new Date().toISOString(),
  });
  if (!gate) throw new Error('finish gate requires scope, target, and command');
  const policy = loadPedPolicy(configPath);
  const finishGates = policy.finishGates.filter((item) => item.id !== gate.id).concat(gate);
  savePedPolicy({ finishGates }, configPath);
  return gate;
}

export function removeFinishGate(id: string, configPath = pedConfigPath()): boolean {
  const policy = loadPedPolicy(configPath);
  const finishGates = policy.finishGates.filter((item) => item.id !== id);
  if (finishGates.length === policy.finishGates.length) return false;
  savePedPolicy({ finishGates }, configPath);
  return true;
}

export function findMatchingFinishGate(policy: PedPolicy, sessionId: string | null | undefined, cwd: string | null | undefined): FinishGateRule | null {
  if (sessionId) {
    const sessionRule = policy.finishGates.find((rule) => rule.enabled && rule.scope === 'session' && rule.target === sessionId);
    if (sessionRule) return sessionRule;
  }
  if (!cwd) return null;
  const cleanCwd = normalizeFinishGateTarget(cwd);
  const matches = policy.finishGates.filter((rule) => {
    if (!rule.enabled || rule.scope !== 'cwd') return false;
    const target = normalizeFinishGateTarget(rule.target);
    return cleanCwd === target || cleanCwd.startsWith(target === '/' ? '/' : `${target}/`);
  });
  matches.sort((a, b) => normalizeFinishGateTarget(b.target).length - normalizeFinishGateTarget(a.target).length);
  return matches[0] ?? null;
}
