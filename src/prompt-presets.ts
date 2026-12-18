import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { devinppDataDir } from './state-paths.ts';

export interface PromptPreset {
  id: string;
  slug: string;
  title: string;
  description: string;
  body: string;
  tags: string[];
  builtin?: boolean;
  customized?: boolean;
  originalBody?: string;
  updatedAt: string;
}

function presetsPath(): string {
  return process.env.DEVINPP_PROMPTS_PATH ?? join(devinppDataDir(), 'prompt-presets.json');
}

export const BUILTIN_PROMPT_PRESETS: PromptPreset[] = [
  {
    id: 'builtin-restate',
    slug: 'restate',
    title: '复述目标防跑偏 (@poteto)',
    description: '动代码前先让 AI 用自己的话压缩需求与目标，10秒暴露理解偏差',
    body: 'Restate in your own words what you think my goals are and what the problem I\'m trying to solve is. Do not edit code until we align.\n\nContext:\n$ARGUMENTS',
    tags: ['align', 'poteto'],
    builtin: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'builtin-delusional',
    slug: 'delusional',
    title: '极限放大目标 (@poteto)',
    description: '跳出保守局部修补，迫使寻找架构级解法（加速/删代码/属性测试/不变量）',
    body: 'Push past incremental local patches and aim for a structural solution on: $ARGUMENTS\n\nApply whichever of these fits best, with a hard verification floor:\n- Make this 100x faster\n- Delete half the code without breaking anything\n- Turn every bug we\'ve fixed into a property test\n- Find all implicit invariants, formally verify them or find counterexamples',
    tags: ['structural', 'poteto'],
    builtin: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'builtin-empirical',
    slug: 'empirical',
    title: '实证优先禁猜想 (@poteto)',
    description: '先复现、先实测、先排除干扰变量，拿真实产物与数据说话',
    body: 'Be empirical. Prove empirically.\n\nTarget: $ARGUMENTS\n\nBefore proposing a fix or claiming done:\n1. Reproduce and measure the baseline directly against the real artifact (not a proxy).\n2. State your premise and test it directly.\n3. Rule out confounds and show exact before/after numbers and evidence.',
    tags: ['evidence', 'poteto'],
    builtin: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'builtin-audit-docs',
    slug: 'audit-docs',
    title: '审计精简规则与文档 (@poteto)',
    description: '四步清理膨胀的 AGENTS.md / skills / 规则，把可机检规则转成 lint 与测试',
    body: 'Audit all unstructured agent-facing text in this repo (AGENTS.md, skills, rules, architecture/spec markdown) and replace as much of it as possible with executable code, types, lints, and tests. Focus area: $ARGUMENTS\n\n1. Inventory every doc/rule/skill with byte size and classify each claim: restates code/types (delete), mechanically enforceable (turn into lint/type/test then delete prose), or irreducible judgment call (keep only if concise).\n2. Move enforceable rules into checks/tests first and delete dead prose.\n3. Report what was deleted, what became an automated check, and what remains.',
    tags: ['docs', 'poteto'],
    builtin: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'builtin-reframe',
    slug: 'reframe',
    title: '专业术语升维需求 (@poteto)',
    description: '词汇即能力：先列出 8-12 个跨领域专业概念，再用高维词汇重写方案',
    body: 'Vocabulary is capability: you can only ask for what you can imagine.\n\nRough goal: $ARGUMENTS\n\n1. List 8-12 sharp domain terms and isomorphic concepts from adjacent fields (e.g. perceived latency, progressive disclosure, information scent, coyote time, liveness, linearizability, backpressure) that illuminate this problem.\n2. Explain in one line how each term reframes our design.\n3. Rewrite my requirement using those precise terms into a crisp engineering spec.',
    tags: ['design', 'poteto'],
    builtin: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'builtin-invariants',
    slug: 'invariants',
    title: '提取隐式不变量找反例 (@poteto)',
    description: '挖掘系统隐式状态机与不变量，构造反例或属性测试',
    body: 'Find all implicit invariants in: $ARGUMENTS\n\n1. List every state transition, boundary assumption, and cross-file invariant.\n2. Try to break each one by constructing concrete counterexamples (race conditions, partial failures, edge inputs).\n3. Convert real invariants into executable tests or type-level constraints.',
    tags: ['invariants', 'poteto'],
    builtin: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'builtin-demo-first',
    slug: 'demo-first',
    title: '直接带可运行 Demo 回来 (@poteto)',
    description: '别问「要不要做」，做 2-3 个可对比原型并用真机结果说话',
    body: 'Don\'t ask whether to do it — come back with a working demo for: $ARGUMENTS\n\nPrototype 2-3 distinct approaches, run them against real inputs, compare trade-offs with concrete evidence, and recommend the winner.',
    tags: ['prototype', 'poteto'],
    builtin: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'builtin-prune-comments',
    slug: 'prune-comments',
    title: '清理废话注释与绕路代码 (@poteto)',
    description: '识别无用注释与 workaround，区分哪些该重构根因、哪些直接删除',
    body: 'Audit comments and workaround code in: $ARGUMENTS\n\nIdentify useless comments and defensive workarounds masking root causes. Present a concise plan separating what should be solved properly by refactoring vs what can be deleted outright, then execute after verification.',
    tags: ['hygiene', 'poteto'],
    builtin: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'builtin-catchup',
    slug: 'catchup',
    title: '进度速览与待决清单 (@poteto)',
    description: '多会话并行后的高密度汇报，附带足够上下文让你直接拍板',
    body: 'Catch me up on everything since my last message on: $ARGUMENTS\n\nGive an executive summary: what changed, verified evidence, remaining risks, and any action items with enough concrete context for me to make a call immediately.',
    tags: ['summary', 'poteto'],
    builtin: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

const BUILTIN_BY_SLUG = new Map(BUILTIN_PROMPT_PRESETS.map((p) => [p.slug, p]));

function atomicWriteJson(path: string, data: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  renameSync(tmp, path);
}

function normalizePreset(raw: any): PromptPreset | null {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'string' || typeof raw.slug !== 'string' || typeof raw.body !== 'string') return null;
  return {
    id: raw.id,
    slug: raw.slug,
    title: typeof raw.title === 'string' ? raw.title : raw.slug,
    description: typeof raw.description === 'string' ? raw.description : '',
    body: raw.body,
    tags: Array.isArray(raw.tags) ? raw.tags.filter((t: unknown) => typeof t === 'string') : [],
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

// The store holds ONLY user-created presets and overrides of builtin slugs.
// Legacy stores pre-seeded verbatim builtin copies; drop exact copies silently,
// and treat modified copies of builtin slugs as overrides.
function readStore(): { items: PromptPreset[] } {
  const path = presetsPath();
  if (!existsSync(path)) return { items: [] };
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    const items = Array.isArray(parsed?.items) ? parsed.items.map(normalizePreset).filter(Boolean) as PromptPreset[] : [];
    return {
      items: items.filter((p) => {
        const builtin = BUILTIN_BY_SLUG.get(p.slug);
        if (builtin && builtin.body === p.body && builtin.title === p.title && !p.builtin) return false;
        if (builtin && builtin.body === p.body && builtin.title === p.title) return false;
        return true;
      }),
    };
  } catch {
    return { items: [] };
  }
}

export function listPromptPresets(): PromptPreset[] {
  const store = readStore();
  const out: PromptPreset[] = [];
  for (const builtin of BUILTIN_PROMPT_PRESETS) {
    const override = store.items.find((p) => p.slug === builtin.slug);
    if (override) {
      out.push({ ...override, builtin: true, customized: true, originalBody: builtin.body });
    } else {
      out.push({ ...builtin, customized: false });
    }
  }
  for (const item of store.items) {
    if (!BUILTIN_BY_SLUG.has(item.slug)) out.push({ ...item, builtin: false, customized: false });
  }
  return out;
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,60}$/;

export function upsertPromptPreset(input: { id?: string; slug: string; title: string; description?: string; body: string; tags?: string[] }): PromptPreset {
  const slug = String(input.slug ?? '').trim().toLowerCase();
  if (!SLUG_RE.test(slug)) throw new Error('slug must be lowercase letters/digits/dashes, 1-61 chars');
  const title = String(input.title ?? '').trim();
  if (!title || title.length > 120) throw new Error('title must be 1-120 chars');
  const body = String(input.body ?? '');
  if (!body.trim() || body.length > 8000) throw new Error('body must be 1-8000 chars');
  const tags = Array.isArray(input.tags) ? input.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 12) : [];
  const description = String(input.description ?? '').trim().slice(0, 200);
  const store = readStore();
  const now = new Date().toISOString();
  const existingIdx = input.id
    ? store.items.findIndex((p) => p.id === input.id)
    : store.items.findIndex((p) => p.slug === slug);
  if (existingIdx >= 0) {
    const existing = store.items[existingIdx];
    const updated: PromptPreset = { ...existing, slug, title, description, body, tags, updatedAt: now };
    store.items[existingIdx] = updated;
    atomicWriteJson(presetsPath(), store);
    const builtin = BUILTIN_BY_SLUG.get(slug);
    return builtin ? { ...updated, builtin: true, customized: true, originalBody: builtin.body } : updated;
  }
  const preset: PromptPreset = {
    id: `p-${randomUUID().slice(0, 8)}`,
    slug, title, description, body, tags, updatedAt: now,
  };
  store.items.push(preset);
  atomicWriteJson(presetsPath(), store);
  const builtin = BUILTIN_BY_SLUG.get(slug);
  return builtin ? { ...preset, builtin: true, customized: true, originalBody: builtin.body } : preset;
}

export function resetPromptPreset(slug: string): { ok: true; preset: PromptPreset } | { ok: false; error: string } {
  const clean = String(slug ?? '').trim().toLowerCase();
  const builtin = BUILTIN_BY_SLUG.get(clean);
  if (!builtin) return { ok: false, error: 'not a builtin preset' };
  const store = readStore();
  const idx = store.items.findIndex((p) => p.slug === clean);
  if (idx >= 0) {
    store.items.splice(idx, 1);
    atomicWriteJson(presetsPath(), store);
  }
  return { ok: true, preset: { ...builtin, customized: false } };
}

export function deletePromptPreset(id: string): boolean {
  const store = readStore();
  const idx = store.items.findIndex((p) => p.id === id || p.slug === id);
  if (idx < 0) {
    if (BUILTIN_BY_SLUG.has(id) || BUILTIN_PROMPT_PRESETS.some((p) => p.id === id)) {
      throw new Error('builtin presets cannot be deleted; use reset to revert a customized builtin');
    }
    return false;
  }
  if (BUILTIN_BY_SLUG.has(store.items[idx].slug)) throw new Error('builtin presets cannot be deleted; use reset to revert a customized builtin');
  store.items.splice(idx, 1);
  atomicWriteJson(presetsPath(), store);
  return true;
}

function splitArgs(argsText: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let has = false;
  for (const ch of argsText.trim()) {
    if (quote) {
      if (ch === quote) { quote = null; } else { cur += ch; }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) { out.push(cur); cur = ''; has = false; }
    } else {
      cur += ch;
    }
  }
  if (cur || has) out.push(cur);
  return out;
}

export function expandPromptTemplate(body: string, argsText: string): { ok: true; text: string } | { ok: false; missing: string[] } {
  const trimmed = argsText.trim();
  const positional: string[] = [];
  const named = new Map<string, string>();
  for (const token of splitArgs(argsText)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(token);
    if (match) named.set(match[1], match[2]);
    else positional.push(token);
  }
  const missing: string[] = [];
  const text = body.replace(/\$\$|\$ARGUMENTS|\$[1-9]|\$[A-Z][A-Z0-9_]*/g, (token) => {
    if (token === '$$') return '\u0000DOLLAR\u0000';
    if (token === '$ARGUMENTS') return trimmed;
    if (/^\$[1-9]$/.test(token)) return positional[Number(token[1]) - 1] ?? '';
    const name = token.slice(1);
    if (named.has(name)) return named.get(name)!;
    missing.push(name);
    return token;
  });
  if (missing.length) return { ok: false, missing: [...new Set(missing)] };
  const cleaned = text
    .replaceAll('\u0000DOLLAR\u0000', '$')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();
  return { ok: true, text: cleaned };
}

export function expandPromptPreset(slugOrId: string, argsText: string): ({ ok: true; text: string; preset: PromptPreset } | { ok: false; missing?: string[]; error?: string }) {
  const preset = listPromptPresets().find((p) => p.slug === slugOrId || p.id === slugOrId);
  if (!preset) return { ok: false, error: `preset not found: ${slugOrId}` };
  const expanded = expandPromptTemplate(preset.body, argsText);
  if (!expanded.ok) return { ok: false, missing: expanded.missing };
  return { ok: true, text: expanded.text, preset };
}
