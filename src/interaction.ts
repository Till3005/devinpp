import { randomBytes } from 'node:crypto';

export type InteractionKind = 'question' | 'permission';

export interface ElicitationField {
  name: string;
  title: string;
  description: string | null;
  type: 'string' | 'number' | 'integer' | 'boolean' | 'multi_select';
  required: boolean;
  enumValues: string[] | null;
  enumNames: string[] | null;
  allowOther: boolean;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  defaultValue?: unknown;
}

export interface PermissionDecisionChoice {
  decision: 'allow_once' | 'allow_session' | 'reject_once' | 'reject_always';
  label: string;
  optionId: string;
}

export interface PendingInteractionView {
  id: string;
  sessionId: string;
  kind: InteractionKind;
  createdAt: string;
  expiresAt: string;
  title: string;
  message: string | null;
  fields?: ElicitationField[];
  toolName?: string | null;
  toolSummary?: string | null;
  decisions?: Array<{ decision: PermissionDecisionChoice['decision']; label: string }>;
}

function strings(value: unknown) {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string') ? value as string[] : null;
}

function numberOrUndefined(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function parseElicitationRequest(params: any): { message: string; fields: ElicitationField[] } | null {
  if (!params || typeof params !== 'object') return null;
  if (params.mode === 'url' || typeof params.url === 'string') return null;
  const schema = params.requestedSchema;
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return null;
  const properties = schema.properties;
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return null;
  const entries = Object.entries(properties);
  if (!entries.length || entries.length > 12) return null;
  const required = new Set(Array.isArray(schema.required) ? schema.required.filter((name: unknown) => typeof name === 'string') : []);
  const fields: ElicitationField[] = [];
  for (const [name, raw] of entries) {
    if (!name || !raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const spec = raw as any;
    const base = {
      name,
      title: typeof spec.title === 'string' && spec.title.trim() ? spec.title.slice(0, 200) : name,
      description: typeof spec.description === 'string' ? spec.description.slice(0, 1000) : null,
      required: required.has(name),
      enumValues: null,
      enumNames: null,
      allowOther: spec._meta?.['cognition.ai/allowOther'] === true,
      ...(spec.default !== undefined ? { defaultValue: spec.default } : {}),
    };
    if (spec.type === 'string') {
      const enumValues = strings(spec.enum);
      const enumNames = strings(spec.enumNames);
      fields.push({
        ...base,
        type: 'string',
        enumValues,
        enumNames: enumValues && enumNames && enumNames.length === enumValues.length ? enumNames : null,
        ...(numberOrUndefined(spec.minLength) != null ? { minLength: numberOrUndefined(spec.minLength) } : {}),
        ...(numberOrUndefined(spec.maxLength) != null ? { maxLength: numberOrUndefined(spec.maxLength) } : {}),
      });
    } else if (spec.type === 'number' || spec.type === 'integer') {
      fields.push({
        ...base,
        type: spec.type,
        ...(numberOrUndefined(spec.minimum) != null ? { minimum: numberOrUndefined(spec.minimum) } : {}),
        ...(numberOrUndefined(spec.maximum) != null ? { maximum: numberOrUndefined(spec.maximum) } : {}),
      });
    } else if (spec.type === 'boolean') {
      fields.push({ ...base, type: 'boolean' });
    } else if (spec.type === 'array' && spec.items && typeof spec.items === 'object' && !Array.isArray(spec.items) && spec.items.type === 'string') {
      const enumValues = strings(spec.items.enum);
      if (!enumValues) return null;
      const enumNames = strings(spec.items.enumNames ?? spec.enumNames);
      fields.push({
        ...base,
        type: 'multi_select',
        enumValues,
        enumNames: enumNames && enumNames.length === enumValues.length ? enumNames : null,
      });
    } else {
      return null;
    }
  }
  const message = typeof params.message === 'string' && params.message.trim() ? params.message.slice(0, 2000) : 'Input requested';
  return { message, fields };
}

function missingValue(value: unknown) {
  return value == null || value === '' || (Array.isArray(value) && value.length === 0);
}

export function validateElicitationResponse(fields: ElicitationField[], action: 'accept' | 'decline' | 'cancel', content: Record<string, unknown> = {}): { action: 'accept'; content: Record<string, unknown> } | { action: 'decline' | 'cancel' } {
  if (action === 'decline' || action === 'cancel') return { action };
  if (!content || typeof content !== 'object' || Array.isArray(content)) throw new Error('elicitation content must be an object');
  const clean: Record<string, unknown> = {};
  for (const field of fields) {
    const value = content[field.name] !== undefined ? content[field.name] : field.defaultValue;
    if (missingValue(value)) {
      if (field.required) throw new Error(`missing required field: ${field.name}`);
      continue;
    }
    if (field.type === 'string') {
      if (typeof value !== 'string') throw new Error(`field ${field.name} must be a string`);
      const maxLength = field.allowOther ? field.maxLength ?? 2000 : field.maxLength;
      if (field.minLength != null && value.length < field.minLength) throw new Error(`field ${field.name} is shorter than ${field.minLength} characters`);
      if (maxLength != null && value.length > maxLength) throw new Error(`field ${field.name} is longer than ${maxLength} characters`);
      if (field.enumValues && !field.enumValues.includes(value) && !field.allowOther) throw new Error(`field ${field.name} must be one of the offered choices`);
      clean[field.name] = value;
    } else if (field.type === 'number' || field.type === 'integer') {
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`field ${field.name} must be a number`);
      if (field.type === 'integer' && !Number.isInteger(value)) throw new Error(`field ${field.name} must be an integer`);
      if (field.minimum != null && value < field.minimum) throw new Error(`field ${field.name} must be at least ${field.minimum}`);
      if (field.maximum != null && value > field.maximum) throw new Error(`field ${field.name} must be at most ${field.maximum}`);
      clean[field.name] = value;
    } else if (field.type === 'boolean') {
      if (typeof value !== 'boolean') throw new Error(`field ${field.name} must be a boolean`);
      clean[field.name] = value;
    } else {
      if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) throw new Error(`field ${field.name} must be an array of strings`);
      const invalid = value.filter((entry) => !(field.enumValues ?? []).includes(entry));
      if (invalid.length) throw new Error(`field ${field.name} contains unsupported choices`);
      clean[field.name] = [...new Set(value)];
    }
  }
  return { action: 'accept', content: clean };
}

function normalizedOptionKey(value: unknown) {
  return String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function findUniqueDecision(options: any[], decision: PermissionDecisionChoice['decision'], aliases: string[]) {
  const matches = options.filter((option) => {
    const kind = normalizedOptionKey(option?.kind);
    const optionId = normalizedOptionKey(option?.optionId ?? option?.id);
    return aliases.includes(kind) || aliases.some((alias) => optionId.includes(alias));
  });
  if (matches.length !== 1) return null;
  const option = matches[0];
  const optionId = option?.optionId ?? option?.id;
  if (typeof optionId !== 'string' || !optionId) return null;
  return {
    decision,
    label: String(option?.name ?? option?.label ?? option?.title ?? decision).slice(0, 120),
    optionId,
  };
}

export function mapPermissionDecisions(params: any): PermissionDecisionChoice[] {
  const options = Array.isArray(params?.options) ? params.options : [];
  return [
    findUniqueDecision(options, 'allow_once', ['allow_once']),
    findUniqueDecision(options, 'allow_session', ['allow_always']),
    findUniqueDecision(options, 'reject_once', ['reject_once']),
    findUniqueDecision(options, 'reject_always', ['reject_always']),
  ].filter((choice): choice is PermissionDecisionChoice => Boolean(choice));
}

interface PendingEntry {
  view: PendingInteractionView;
  timeout: NodeJS.Timeout;
  resolve: (value: any) => void;
  fields?: ElicitationField[];
  choices?: PermissionDecisionChoice[];
  settled: boolean;
}

function boundedSummary(value: unknown, max = 180) {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return text ? text.replace(/\s+/g, ' ').trim().slice(0, max) : null;
  } catch {
    return null;
  }
}

export class InteractionBroker {
  #pending = new Map<string, PendingEntry>();
  #defaultTimeoutMs: number;
  #onChange?: (event: { kind: 'enqueued' | 'resolved' | 'timeout' | 'cancelled'; view: PendingInteractionView }) => void;

  constructor(opts: { defaultTimeoutMs?: number; onChange?: (event: { kind: 'enqueued' | 'resolved' | 'timeout' | 'cancelled'; view: PendingInteractionView }) => void } = {}) {
    this.#defaultTimeoutMs = Math.max(1000, opts.defaultTimeoutMs ?? 10 * 60_000);
    this.#onChange = opts.onChange;
  }

  #enqueue(sessionId: string, kind: InteractionKind, viewBase: Omit<PendingInteractionView, 'id' | 'sessionId' | 'kind' | 'createdAt' | 'expiresAt'>, fallback: any, timeoutMs?: number, fields?: ElicitationField[], choices?: PermissionDecisionChoice[]) {
    const id = `inter_${randomBytes(12).toString('hex')}`;
    const ttl = Math.min(24 * 60 * 60 * 1000, Math.max(1000, timeoutMs ?? this.#defaultTimeoutMs));
    const createdAt = new Date();
    const view: PendingInteractionView = {
      id,
      sessionId,
      kind,
      createdAt: createdAt.toISOString(),
      expiresAt: new Date(createdAt.getTime() + ttl).toISOString(),
      ...viewBase,
    };
    return new Promise((resolve) => {
      const entry: PendingEntry = {
        view,
        resolve,
        fields,
        choices,
        settled: false,
        timeout: setTimeout(() => this.#settle(id, 'timeout', fallback), ttl).unref(),
      };
      this.#pending.set(id, entry);
      this.#onChange?.({ kind: 'enqueued', view });
    });
  }

  #settle(id: string, eventKind: 'resolved' | 'timeout' | 'cancelled', resolution: any) {
    const entry = this.#pending.get(id);
    if (!entry || entry.settled) return false;
    entry.settled = true;
    clearTimeout(entry.timeout);
    this.#pending.delete(id);
    entry.resolve(resolution);
    this.#onChange?.({ kind: eventKind, view: entry.view });
    return true;
  }

  enqueueQuestion(sessionId: string, params: any, timeoutMs?: number) {
    const parsed = parseElicitationRequest(params);
    if (!parsed) return Promise.resolve({ action: 'cancel' });
    return this.#enqueue(sessionId, 'question', {
      title: typeof params?.title === 'string' && params.title.trim() ? params.title.slice(0, 200) : 'Devin 需要你回答',
      message: parsed.message,
      fields: parsed.fields,
    }, { action: 'cancel' }, timeoutMs, parsed.fields);
  }

  enqueuePermission(sessionId: string, params: any, timeoutMs?: number) {
    const choices = mapPermissionDecisions(params);
    if (!choices.length) return Promise.resolve({ outcome: { outcome: 'cancelled' } });
    const tool = params?.toolCall ?? params?.tool_call ?? {};
    return this.#enqueue(sessionId, 'permission', {
      title: typeof params?.title === 'string' && params.title.trim() ? params.title.slice(0, 200) : 'Devin 请求权限',
      message: typeof params?.message === 'string' ? params.message.slice(0, 1000) : null,
      toolName: typeof tool?.title === 'string' ? tool.title.slice(0, 120) : typeof tool?.kind === 'string' ? tool.kind.slice(0, 80) : null,
      toolSummary: boundedSummary(tool?.rawInput ?? tool?.input ?? tool),
      decisions: choices.map(({ decision, label }) => ({ decision, label })),
    }, { outcome: { outcome: 'cancelled' } }, timeoutMs, undefined, choices);
  }

  list(sessionId?: string): PendingInteractionView[] {
    return [...this.#pending.values()]
      .map((entry) => entry.view)
      .filter((view) => !sessionId || view.sessionId === sessionId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  respond(id: string, input: { action?: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown>; decision?: PermissionDecisionChoice['decision'] }) {
    const entry = this.#pending.get(id);
    if (!entry || entry.settled) return null;
    if (entry.view.kind === 'question') {
      const action = input.action ?? 'accept';
      if (!['accept', 'decline', 'cancel'].includes(action)) throw new Error(`invalid question action: ${String(action)}`);
      const resolution = validateElicitationResponse(entry.fields ?? [], action as 'accept' | 'decline' | 'cancel', input.content);
      this.#settle(id, 'resolved', resolution);
    } else {
      let resolution: any;
      if (input.action === 'cancel' || input.action === 'decline') {
        resolution = { outcome: { outcome: 'cancelled' } };
      } else {
        if (!input.decision) throw new Error('permission decision is required');
        const choice = entry.choices?.find((item) => item.decision === input.decision);
        if (!choice) throw new Error(`permission decision is not available: ${input.decision}`);
        resolution = { outcome: { outcome: 'selected', optionId: choice.optionId } };
      }
      this.#settle(id, 'resolved', resolution);
    }
    return { id, sessionId: entry.view.sessionId, kind: entry.view.kind };
  }

  cancelSession(sessionId: string) {
    let count = 0;
    for (const [id, entry] of [...this.#pending.entries()]) {
      if (entry.view.sessionId !== sessionId) continue;
      const fallback = entry.view.kind === 'question' ? { action: 'cancel' } : { outcome: { outcome: 'cancelled' } };
      if (this.#settle(id, 'cancelled', fallback)) count += 1;
    }
    return count;
  }
}
