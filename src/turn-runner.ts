import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { AcpClient } from './acp-client.ts';
import { assertPromptCompleted, connectAuthed, isHighRiskPermission, releaseSessionOwnership, unattendedPermissionOutcome, type ConnectAuthedOptions } from './actions.ts';
import { loadFeatures } from './features.ts';
import type { InteractionBroker } from './interaction.ts';
import { appendEvent } from './ledger.ts';
import { findModelCatalogEntry, readModelCatalog } from './model-catalog.ts';
import { applyPolicy, loadPolicy } from './policy.ts';

export interface ActiveTurnView {
  turnId: string;
  sessionId: string | null;
  kind: 'create' | 'steer';
  cwd: string;
  requestedModelId: string | null;
  appliedModelId: string | null;
  status: 'starting' | 'running' | 'awaiting_input' | 'completed' | 'failed' | 'cancelled';
  startedAt: string;
  finishedAt: string | null;
  lastSnippet: string | null;
  stopReason: string | null;
  outputTokens: number | null;
  error: string | null;
}

interface TurnInternal {
  view: ActiveTurnView;
  client: AcpClient | null;
  cancelRequested: boolean;
  completion: Promise<void> | null;
  started: Promise<void>;
  startedResolve: () => void;
}

function copyTurn(view: ActiveTurnView): ActiveTurnView {
  return { ...view };
}

function activeStatus(status: ActiveTurnView['status']) {
  return status === 'starting' || status === 'running' || status === 'awaiting_input';
}

function snippetFromUpdate(params: any) {
  const update = params?.update ?? {};
  if (update.sessionUpdate !== 'agent_message_chunk') return null;
  const content = update.content;
  const text = typeof content?.text === 'string' ? content.text : typeof content?.content === 'string' ? content.content : null;
  return text ? text.replace(/\s+/g, ' ').trim().slice(0, 500) : null;
}

function modelOptionValues(session: any) {
  const option = (session?.configOptions ?? []).find((item: any) => item?.id === 'model');
  return Array.isArray(option?.options) ? option.options.map((item: any) => String(item?.value ?? item?.id ?? '')).filter(Boolean) : [];
}

function stripEvidence(result: any) {
  const { _devinppEvidence, ...clean } = result ?? {};
  return clean;
}

export class TurnRunner {
  #ledgerDir: string;
  #broker: InteractionBroker;
  #onChange?: (turn: ActiveTurnView) => void;
  #bin?: string;
  #connect: typeof connectAuthed;
  #catalogProvider: () => ReturnType<typeof readModelCatalog>;
  #policyProvider: typeof loadPolicy;
  #featuresProvider: typeof loadFeatures;
  #turns = new Map<string, TurnInternal>();

  constructor(opts: {
    ledgerDir: string;
    broker: InteractionBroker;
    onChange?: (turn: ActiveTurnView) => void;
    bin?: string;
    connect?: typeof connectAuthed;
    catalogProvider?: () => ReturnType<typeof readModelCatalog>;
    policyProvider?: typeof loadPolicy;
    featuresProvider?: typeof loadFeatures;
  }) {
    this.#ledgerDir = opts.ledgerDir;
    this.#broker = opts.broker;
    this.#onChange = opts.onChange;
    this.#bin = opts.bin;
    this.#connect = opts.connect ?? connectAuthed;
    this.#catalogProvider = opts.catalogProvider ?? (() => readModelCatalog({ bin: opts.bin }));
    this.#policyProvider = opts.policyProvider ?? loadPolicy;
    this.#featuresProvider = opts.featuresProvider ?? loadFeatures;
  }

  #emit(internal: TurnInternal) {
    this.#onChange?.(copyTurn(internal.view));
  }

  #validateModel(modelId: string | null | undefined) {
    const requested = typeof modelId === 'string' && modelId.trim() ? modelId.trim() : null;
    if (!requested) return null;
    const catalog = this.#catalogProvider();
    const entry = findModelCatalogEntry(catalog.entries, requested);
    if (!entry) {
      const error = new Error(`model is not in the official catalog: ${requested}`);
      (error as any).statusCode = 400;
      throw error;
    }
    const policy = this.#policyProvider();
    if (policy.masterSwitch && policy.mode === 'enforce') {
      const allowedUids = policy.allowedModels.map((model) => findModelCatalogEntry(catalog.entries, model)?.uid ?? model);
      if (!allowedUids.includes(entry.uid) || entry.free !== true) {
        const error = new Error(`cost-guard enforce rejected paid or non-allowlisted model: ${entry.uid}`);
        (error as any).statusCode = 403;
        throw error;
      }
    }
    return entry.uid;
  }

  #newTurn(kind: ActiveTurnView['kind'], cwd: string, requestedModelId: string | null) {
    const view: ActiveTurnView = {
      turnId: `turn_${randomBytes(12).toString('hex')}`,
      sessionId: null,
      kind,
      cwd,
      requestedModelId,
      appliedModelId: null,
      status: 'starting',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      lastSnippet: null,
      stopReason: null,
      outputTokens: null,
      error: null,
    };
    let startedResolve!: () => void;
    const started = new Promise<void>((resolve) => { startedResolve = resolve; });
    const internal: TurnInternal = { view, client: null, cancelRequested: false, completion: null, started, startedResolve };
    this.#turns.set(view.turnId, internal);
    this.#emit(internal);
    return internal;
  }

  #finish(internal: TurnInternal, status: ActiveTurnView['status'], error: unknown = null) {
    if (internal.view.finishedAt) return;
    internal.view.status = status;
    internal.view.finishedAt = new Date().toISOString();
    if (error != null) internal.view.error = error instanceof Error ? error.message.slice(0, 1000) : String(error).slice(0, 1000);
    this.#emit(internal);
    const finished = [...this.#turns.values()].filter((turn) => !activeStatus(turn.view.status));
    if (finished.length > 80) {
      for (const old of finished.slice(0, finished.length - 80)) this.#turns.delete(old.view.turnId);
    }
  }

  #noteUpdate(internal: TurnInternal, params: any) {
    const sessionId = String(params?.sessionId ?? '');
    if (internal.view.sessionId && sessionId && sessionId !== internal.view.sessionId) return;
    const snippet = snippetFromUpdate(params);
    if (snippet) {
      internal.view.lastSnippet = (internal.view.lastSnippet ? `${internal.view.lastSnippet} ${snippet}` : snippet).slice(-500);
      this.#emit(internal);
    }
  }

  async #awaitInput<T>(internal: TurnInternal, pending: Promise<T>): Promise<T> {
    if (activeStatus(internal.view.status)) {
      internal.view.status = 'awaiting_input';
      this.#emit(internal);
    }
    try {
      return await pending;
    } finally {
      if (internal.view.status === 'awaiting_input') {
        internal.view.status = 'running';
        this.#emit(internal);
      }
    }
  }

  #connectOptions(internal: TurnInternal, interactive: boolean): ConnectAuthedOptions {
    return {
      bin: this.#bin,
      advertiseElicitation: true,
      onEvent: (_method, params) => this.#noteUpdate(internal, params),
      onElicitation: async (params) => this.#awaitInput(internal, this.#broker.enqueueQuestion(String(params?.sessionId ?? internal.view.sessionId ?? ''), params)),
      onPermission: async (params) => {
        const features = this.#featuresProvider();
        if (interactive && (!features.autoApproveSafeTools || isHighRiskPermission(params))) {
          return this.#awaitInput(internal, this.#broker.enqueuePermission(String(params?.sessionId ?? internal.view.sessionId ?? ''), params));
        }
        return stripEvidence(unattendedPermissionOutcome(params));
      },
    };
  }

  async #prepareSession(internal: TurnInternal, client: AcpClient, session: any, requestedModel: string | null) {
    const sessionId = String(session?.sessionId ?? '');
    if (!sessionId) throw new Error('ACP did not return a sessionId');
    internal.view.sessionId = sessionId;
    this.#emit(internal);
    let currentSession = session;
    if (requestedModel) {
      const values = modelOptionValues(session);
      if (values.length && !values.includes(requestedModel)) throw new Error(`session does not offer model ${requestedModel}`);
      const updated = await client.setConfigOption(sessionId, 'model', requestedModel);
      currentSession = { ...currentSession, configOptions: updated?.configOptions ?? currentSession.configOptions };
    }
    const applied = await applyPolicy(client, sessionId, currentSession, this.#policyProvider(), {
      log: () => {},
      catalogEntries: this.#catalogProvider().entries,
      catalogBin: this.#bin,
    });
    internal.view.appliedModelId = applied.model ?? requestedModel;
    this.#emit(internal);
    return sessionId;
  }

  async #run(internal: TurnInternal, kind: 'create' | 'steer', opts: { sessionId?: string; cwd: string; prompt: string; modelId: string | null; interactive: boolean }) {
    let client: AcpClient | null = null;
    let sessionId: string | null = null;
    try {
      client = await this.#connect(this.#connectOptions(internal, opts.interactive));
      internal.client = client;
      const session = kind === 'create'
        ? await client.sessionNew(opts.cwd, [])
        : await client.sessionLoad(String(opts.sessionId), opts.cwd, []);
      sessionId = await this.#prepareSession(internal, client, session, opts.modelId);
      internal.view.status = 'running';
      this.#emit(internal);
      const promptPromise = client.prompt(sessionId, opts.prompt);
      internal.startedResolve();
      const result = assertPromptCompleted(await promptPromise, `${kind} prompt`);
      internal.view.stopReason = result.stopReason ?? null;
      internal.view.outputTokens = Number.isFinite(Number(result.usage?.outputTokens)) ? Number(result.usage.outputTokens) : null;
      appendEvent(join(this.#ledgerDir, `${sessionId}.jsonl`), {
        type: 'steer_sent',
        at: new Date().toISOString(),
        sessionId,
        data: {
          turnId: internal.view.turnId,
          kind,
          text: opts.prompt.slice(0, 500),
          stopReason: internal.view.stopReason,
          outputTokens: internal.view.outputTokens,
          model: internal.view.appliedModelId,
        },
      });
      this.#finish(internal, internal.cancelRequested ? 'cancelled' : 'completed');
    } catch (error) {
      this.#finish(internal, internal.cancelRequested ? 'cancelled' : 'failed', error);
    } finally {
      internal.startedResolve();
      if (client) await releaseSessionOwnership(client, sessionId);
      internal.client = null;
    }
  }

  async startCreate(opts: { cwd: string; prompt: string; modelId?: string | null; interactive?: boolean; wait?: boolean }): Promise<ActiveTurnView> {
    const modelId = this.#validateModel(opts.modelId);
    const internal = this.#newTurn('create', opts.cwd, modelId);
    internal.completion = this.#run(internal, 'create', { cwd: opts.cwd, prompt: opts.prompt, modelId, interactive: opts.interactive !== false });
    await internal.started;
    if (opts.wait === true) await internal.completion;
    return copyTurn(internal.view);
  }

  async startSteer(opts: { sessionId: string; cwd: string; prompt: string; modelId?: string | null; interactive?: boolean; wait?: boolean }): Promise<ActiveTurnView> {
    for (const internal of this.#turns.values()) {
      if (internal.view.sessionId === opts.sessionId && activeStatus(internal.view.status)) {
        const error = new Error(`session already has an active turn: ${opts.sessionId}`);
        (error as any).statusCode = 409;
        throw error;
      }
    }
    const modelId = this.#validateModel(opts.modelId);
    const internal = this.#newTurn('steer', opts.cwd, modelId);
    internal.view.sessionId = opts.sessionId;
    internal.completion = this.#run(internal, 'steer', { sessionId: opts.sessionId, cwd: opts.cwd, prompt: opts.prompt, modelId, interactive: opts.interactive !== false });
    await internal.started;
    if (opts.wait === true) await internal.completion;
    return copyTurn(internal.view);
  }

  cancel(sessionId: string): boolean {
    let cancelled = false;
    for (const internal of this.#turns.values()) {
      if (internal.view.sessionId !== sessionId || !activeStatus(internal.view.status)) continue;
      internal.cancelRequested = true;
      try { internal.client?.cancel(sessionId); } catch {
      }
      this.#broker.cancelSession(sessionId);
      internal.view.status = 'cancelled';
      this.#emit(internal);
      cancelled = true;
    }
    return cancelled;
  }

  list(): ActiveTurnView[] {
    return [...this.#turns.values()].reverse().slice(0, 30).map((turn) => copyTurn(turn.view));
  }

  get(turnId: string): ActiveTurnView | null {
    const turn = this.#turns.get(turnId);
    return turn ? copyTurn(turn.view) : null;
  }
}
