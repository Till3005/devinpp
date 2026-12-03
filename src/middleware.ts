import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { judgeModel, loadPolicy } from './policy.ts';
import { loadFeatures } from './features.ts';
import { CONTEXT_PRESSURE_INSTRUCTION } from './context-guard.ts';

export const DEVINPLUS_API_VERSION = 1;

export interface PromptInput {
  sessionId: string;
  text: string;
  reason?: string;
}

export interface HookResult {
  block?: string;
  text?: string;
  data?: unknown;
}

export interface UiContribution {
  statusItems?: { id: string; text: string; title?: string; color?: string }[];
  panels?: { id: string; title: string; lines?: string[] }[];
  pages?: { id: string; title: string; lines?: string[] }[];
  sessionActions?: { id: string; label?: string; title?: string; action?: { type?: string; text?: string; priority?: number } }[];
}

export interface MiddlewareHooks {
  onEvent?: (event: unknown, context: MiddlewareContext) => unknown;
  onPrompt?: (input: PromptInput, context: MiddlewareContext) => HookResult | void | Promise<HookResult | void>;
  onResponse?: (response: unknown, context: MiddlewareContext) => unknown;
  onTick?: (context: MiddlewareContext) => unknown;
  onAction?: (action: { type: string; sessionId?: string; data?: unknown }, context: MiddlewareContext) => HookResult | void | Promise<HookResult | void>;
  ui?: UiContribution | (() => UiContribution);
}

export interface MiddlewareContext {
  sessionId?: string;
  source: string;
  apiVersion: number;
  log: (message: string) => void;
}

export interface MiddlewareInfo {
  id: string;
  enabled: boolean;
  builtin: boolean;
  apiVersion: number;
  description: string;
  path?: string;
  error?: string;
  ui?: UiContribution;
  lastTickAt?: string;
  lastTickMs?: number;
  lastTickError?: string;
  tickSkipped?: boolean;
}

const configPath = join(homedir(), '.config', 'devinpp', 'config.json');
const middlewareDir = join(homedir(), '.config', 'devinpp', 'middleware');

function readConfig(path = configPath) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return {}; }
}

function writeConfig(patch: Record<string, unknown>, path = configPath) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify({ ...readConfig(path), ...patch }, null, 2));
}

function enabledMap(path = configPath) {
  return (readConfig(path).middlewareEnabled ?? {}) as Record<string, boolean>;
}

function costGuardMiddleware(): MiddlewareHooks & { description: string } {
  return {
    description: 'built-in cost policy observer; enforcement still happens in applyPolicy before prompts',
    ui() {
      const policy = loadPolicy();
      return {
        statusItems: [{ id: 'cost-guard-mode', text: `guard ${policy.masterSwitch ? policy.mode : 'off'}`, title: 'Devin++ middleware contribution', color: policy.mode === 'enforce' ? '#3fb970' : '#d9a13c' }],
      };
    },
    onPrompt(input) {
      const policy = loadPolicy();
      const verdict = judgeModel(policy, undefined, undefined);
      if (!policy.masterSwitch || policy.mode === 'off') return;
      if (!policy.allowedModels.length) return { block: 'cost-guard has no allowed model configured' };
      if (verdict.action === 'block' && verdict.reasons.length) return { block: verdict.reasons.join('; ') };
    },
    onAction(action) {
      if (action.type === 'session/delete' && loadPolicy().mode === 'enforce') return;
    },
  };
}

function contextGuardMiddleware(): MiddlewareHooks & { description: string } {
  return {
    description: 'prevents context-pressure warnings from causing premature task abandonment; watcher also auto-compacts at safe thresholds',
    ui() {
      return {
        statusItems: [{ id: 'context-guard', text: 'ctx guard', title: 'Auto-compact watched sessions before panic context warnings; substantive prompts get an anti-premature-finish invariant', color: '#3fb970' }],
      };
    },
    onPrompt(input) {
      const text = input.text.trim();
      if (text.startsWith('/') || text.includes('Context-pressure invariant:') || text.length < 240) return;
      return { text: `${input.text}

${CONTEXT_PRESSURE_INSTRUCTION}` };
    },
  };
}

function cacheKeeperMiddleware(): MiddlewareHooks & { description: string } {
  return {
    description: 'experimental cache keep-alive: queues a minimal visible prompt for explicitly enabled watched idle free-model sessions before the estimated cache TTL; disabled by default',
    ui() {
      const enabled = loadFeatures().cacheKeepalive;
      return {
        statusItems: [{ id: 'cache-keeper', text: enabled ? 'cache keepalive' : 'cache keepalive off', title: 'Experimental: warming uses one visible minimal prompt and can consume free-model rate capacity; it never runs unless enabled or manually requested', color: enabled ? '#d9a13c' : undefined }],
      };
    },
  };
}

export class MiddlewareHost {
  #dir: string;
  #configPath: string;

  constructor(dir = middlewareDir, configFile = configPath) {
    this.#dir = dir;
    this.#configPath = configFile;
  }

  #hooks = new Map<string, MiddlewareHooks>();
  #errors = new Map<string, string>();
  #paths = new Map<string, string>();
  #tickState = new Map<string, { at: string; ms: number; error?: string; skipped?: boolean }>();
  #runningTicks = new Map<string, Promise<unknown>>();

  async load() {
    this.#hooks.clear();
    this.#errors.clear();
    this.#paths.clear();
    this.#hooks.set('cost-guard', costGuardMiddleware());
    this.#hooks.set('context-guard', contextGuardMiddleware());
    this.#hooks.set('cache-keeper', cacheKeeperMiddleware());
    mkdirSync(this.#dir, { recursive: true });
    for (const file of readdirSync(this.#dir).filter((f) => f.endsWith('.js') || f.endsWith('.mjs'))) {
      const id = file.replace(/\.m?js$/, '');
      const path = join(this.#dir, file);
      this.#paths.set(id, path);
      try {
        const mod = await import(pathToFileURL(path).href + `?t=${Date.now()}`);
        const hooks = mod.default ?? mod;
        if (!hooks || typeof hooks !== 'object') throw new Error('middleware module must export an object');
        this.#hooks.set(id, hooks as MiddlewareHooks);
      } catch (e) {
        this.#errors.set(id, e instanceof Error ? e.message : String(e));
      }
    }
  }

  list(): MiddlewareInfo[] {
    const enabled = enabledMap(this.#configPath);
    const ids = new Set([...this.#hooks.keys(), ...this.#paths.keys()]);
    return [...ids].sort().map((id) => ({
      id,
      enabled: enabled[id] ?? true,
      builtin: id === 'cost-guard' || id === 'context-guard' || id === 'cache-keeper',
      apiVersion: DEVINPLUS_API_VERSION,
      description: String((this.#hooks.get(id) as any)?.description ?? ''),
      path: this.#paths.get(id),
      error: this.#errors.get(id),
      ui: this.uiFor(id),
      lastTickAt: this.#tickState.get(id)?.at,
      lastTickMs: this.#tickState.get(id)?.ms,
      lastTickError: this.#tickState.get(id)?.error,
      tickSkipped: this.#tickState.get(id)?.skipped === true,
    }));
  }

  uiFor(id: string): UiContribution | undefined {
    const hooks = this.#hooks.get(id) as any;
    try {
      const ui = typeof hooks?.ui === 'function' ? hooks.ui() : hooks?.ui;
      return ui && typeof ui === 'object' ? ui as UiContribution : undefined;
    } catch {
      return undefined;
    }
  }

  setEnabled(id: string, enabled: boolean) {
    const map = enabledMap(this.#configPath);
    map[id] = enabled;
    writeConfig({ middlewareEnabled: map }, this.#configPath);
  }

  context(sessionId: string | undefined, source: string): MiddlewareContext {
    return { sessionId, source, apiVersion: DEVINPLUS_API_VERSION, log: (message) => console.error(`[middleware:${source}] ${message}`) };
  }

  active() {
    if (!loadFeatures().extensionHost) return [];
    const enabled = enabledMap(this.#configPath);
    return [...this.#hooks.entries()].filter(([id]) => enabled[id] ?? true);
  }

  async beforePrompt(input: PromptInput, source = 'cli'): Promise<PromptInput> {
    let current = input;
    const ctx = this.context(input.sessionId, source);
    for (const [id, hooks] of this.active()) {
      try {
        const result = await hooks.onPrompt?.(current, ctx);
        if (result?.block) throw new Error(`middleware ${id} blocked prompt: ${result.block}`);
        if (result?.text) current = { ...current, text: result.text };
      } catch (e) {
        if (e instanceof Error && e.message.startsWith('middleware ')) throw e;
        throw new Error(`middleware ${id} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return current;
  }

  async beforeAction(action: { type: string; sessionId?: string; data?: unknown }, source = 'daemon') {
    const ctx = this.context(action.sessionId, source);
    for (const [id, hooks] of this.active()) {
      const result = await hooks.onAction?.(action, ctx);
      if (result?.block) throw new Error(`middleware ${id} blocked ${action.type}: ${result.block}`);
    }
  }


  async tick(source = 'daemon') {
    const ctx = this.context(undefined, source);
    const configuredTimeoutMs = Number(process.env.DEVINPP_MIDDLEWARE_TICK_TIMEOUT_MS ?? 5_000);
    const timeoutMs = Number.isFinite(configuredTimeoutMs) ? Math.max(100, configuredTimeoutMs) : 5_000;
    await Promise.all(this.active().map(async ([id, hooks]) => {
      if (typeof hooks.onTick !== 'function') return;
      if (this.#runningTicks.has(id)) {
        this.#tickState.set(id, { at: new Date().toISOString(), ms: 0, error: 'previous tick still running; skipped', skipped: true });
        return;
      }
      const started = Date.now();
      const task = Promise.resolve().then(() => hooks.onTick!(ctx));
      this.#runningTicks.set(id, task);
      void task.catch(() => {}).finally(() => {
        if (this.#runningTicks.get(id) === task) this.#runningTicks.delete(id);
      });
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          task,
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`tick timed out after ${timeoutMs}ms`)), timeoutMs); }),
        ]);
        this.#tickState.set(id, { at: new Date().toISOString(), ms: Date.now() - started });
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        this.#tickState.set(id, { at: new Date().toISOString(), ms: Date.now() - started, error });
        console.error(`[middleware:${id}] tick failed: ${error}`);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }));
  }

  emitEvent(event: unknown, sessionId?: string, source = 'watch') {
    const ctx = this.context(sessionId, source);
    for (const [, hooks] of this.active()) void hooks.onEvent?.(event, ctx);
  }

  emitResponse(response: unknown, sessionId?: string, source = 'prompt') {
    const ctx = this.context(sessionId, source);
    for (const [, hooks] of this.active()) void hooks.onResponse?.(response, ctx);
  }
}

export function middlewareDirectory() {
  return middlewareDir;
}
