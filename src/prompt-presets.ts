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
  updatedAt: string;
}

function presetsPath(): string {
  return process.env.DEVINPP_PROMPTS_PATH ?? join(devinppDataDir(), 'prompt-presets.json');
}

const BUILTIN_PRESETS: PromptPreset[] = [
  {
    id: 'builtin-root-cause',
    slug: 'root-cause',
    title: '深度根因排查',
    description: '先复现定位最早根因，拒绝表面兜底',
    body: '排查以下问题：$ARGUMENTS\n先复现并定位最早出错的根因，不要只加表面兜底；给出复现证据、根因位置与最小修复方案。',
    tags: ['debug', 'root-cause'],
    builtin: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'builtin-pr-check',
    slug: 'pr-check',
    title: 'PR 交付前自检',
    description: '边界/并发/安全/测试全覆盖的交付审查',
    body: '对当前分支改动做全面交付前审查（重点关注：$ARGUMENTS）：检查边界条件、错误处理、并发竞争、安全权限与测试覆盖，列出必须修复项和验证命令。',
    tags: ['review', 'pr'],
    builtin: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'builtin-minimal-refactor',
    slug: 'minimal-refactor',
    title: '最小改动重构',
    description: '行为不变的最小 diff 重构',
    body: '按最小改动原则重构 $1，目标：$2。保持对外行为不变，优先删除冗余层和死代码，改完运行现有测试证明无回归。',
    tags: ['refactor'],
    builtin: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'builtin-regression-tests',
    slug: 'regression-tests',
    title: '补齐高价值回归测试',
    description: '行为级回归测试，破坏行为必挂',
    body: '针对 $ARGUMENTS 补充行为级回归测试：覆盖正常路径、失败边界与异常输入，不测内部实现细节，确保测试在破坏行为时必挂。',
    tags: ['test'],
    builtin: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'builtin-security-audit',
    slug: 'security-audit',
    title: '安全与权限边界审计',
    description: '只报告真实可利用问题',
    body: '审计 $ARGUMENTS 的外部输入校验、命令执行安全、路径穿越、凭据泄露与远程权限隔离，只报告真实可利用问题并给出最小修复。',
    tags: ['security'],
    builtin: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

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
    ...(raw.builtin === true ? { builtin: true } : {}),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

function readStore(): { items: PromptPreset[] } {
  const path = presetsPath();
  if (!existsSync(path)) {
    const items = BUILTIN_PRESETS.map((p) => ({ ...p }));
    atomicWriteJson(path, { items });
    return { items };
  }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    const items = Array.isArray(parsed?.items) ? parsed.items.map(normalizePreset).filter(Boolean) as PromptPreset[] : [];
    return { items };
  } catch {
    return { items: [] };
  }
}

export function listPromptPresets(): PromptPreset[] {
  return readStore().items;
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
    : store.items.findIndex((p) => p.slug === slug && !p.builtin);
  if (existingIdx >= 0) {
    const existing = store.items[existingIdx];
    const updated: PromptPreset = { ...existing, slug, title, description, body, tags, updatedAt: now };
    store.items[existingIdx] = updated;
    atomicWriteJson(presetsPath(), store);
    return updated;
  }
  if (store.items.some((p) => p.slug === slug)) throw new Error(`slug already exists: ${slug}`);
  const preset: PromptPreset = {
    id: `p-${randomUUID().slice(0, 8)}`,
    slug, title, description, body, tags, updatedAt: now,
  };
  store.items.push(preset);
  atomicWriteJson(presetsPath(), store);
  return preset;
}

export function deletePromptPreset(id: string): boolean {
  const store = readStore();
  const idx = store.items.findIndex((p) => p.id === id);
  if (idx < 0) return false;
  if (store.items[idx].builtin) throw new Error('builtin presets cannot be deleted');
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
  return { ok: true, text: text.replaceAll('\u0000DOLLAR\u0000', '$') };
}

export function expandPromptPreset(slugOrId: string, argsText: string): ({ ok: true; text: string; preset: PromptPreset } | { ok: false; missing?: string[]; error?: string }) {
  const store = readStore();
  const preset = store.items.find((p) => p.slug === slugOrId || p.id === slugOrId);
  if (!preset) return { ok: false, error: `preset not found: ${slugOrId}` };
  const expanded = expandPromptTemplate(preset.body, argsText);
  if (!expanded.ok) return { ok: false, missing: expanded.missing };
  return { ok: true, text: expanded.text, preset };
}
