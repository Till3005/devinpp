import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const CLIENT_DETAIL_MAX_BYTES = 2048;
const CLIENT_DETAIL_MAX_KEYS = 32;
const CLIENT_STRING_MAX = 500;
const RESERVED_KEYS = new Set(['ts', 'pid', 'role', 'event']);
const SENSITIVE_KEY = /token|secret|password|authorization|cookie|prompt/i;

type DiagnosticsDetail = Record<string, unknown>;

export class DiagnosticsLog {
  private readonly path: string;
  private readonly rotatedPath: string;
  private readonly maxBytes: number;

  constructor(ledgerDir: string, maxBytes = DEFAULT_MAX_BYTES) {
    this.path = join(ledgerDir, 'diagnostics.jsonl');
    this.rotatedPath = join(ledgerDir, 'diagnostics.1.jsonl');
    this.maxBytes = maxBytes;
  }

  write(role: string, event: string, detail: DiagnosticsDetail = {}): boolean {
    try {
      const entry = { ...detail, ts: new Date().toISOString(), pid: process.pid, role, event };
      const line = `${JSON.stringify(entry)}\n`;
      mkdirSync(dirname(this.path), { recursive: true });
      const size = existsSync(this.path) ? statSync(this.path).size : 0;
      if (size > 0 && size + Buffer.byteLength(line) > this.maxBytes) renameSync(this.path, this.rotatedPath);
      appendFileSync(this.path, line);
      return true;
    } catch {
      return false;
    }
  }
}

function entriesFrom(path: string): Array<Record<string, unknown>> {
  if (!existsSync(path)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && typeof parsed.ts === 'string' && typeof parsed.pid === 'number' && typeof parsed.role === 'string' && typeof parsed.event === 'string') out.push(parsed);
    } catch {
    }
  }
  return out;
}

export function tailDiagnosticsEntries(ledgerDir: string, count = 200): Array<Record<string, unknown>> {
  const limit = Math.max(0, Math.floor(count));
  if (!limit) return [];
  return [
    ...entriesFrom(join(ledgerDir, 'diagnostics.1.jsonl')),
    ...entriesFrom(join(ledgerDir, 'diagnostics.jsonl')),
  ].slice(-limit);
}

export function normalizeDiagnosticsClientEvent(input: unknown): { ok: true; role: string; event: string; detail: DiagnosticsDetail } | { ok: false; error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'object body required' };
  const body = input as Record<string, unknown>;
  const role = typeof body.role === 'string' ? body.role.trim() : '';
  const event = typeof body.event === 'string' ? body.event.trim() : '';
  if (!role || role.length > 80) return { ok: false, error: 'role must be a string of 1-80 chars' };
  if (!event || event.length > 120) return { ok: false, error: 'event must be a string of 1-120 chars' };
  const detail: DiagnosticsDetail = {};
  if (body.detail !== undefined) {
    if (!body.detail || typeof body.detail !== 'object' || Array.isArray(body.detail)) return { ok: false, error: 'detail must be an object' };
    const entries = Object.entries(body.detail as Record<string, unknown>);
    if (entries.length > CLIENT_DETAIL_MAX_KEYS) return { ok: false, error: 'detail has too many keys' };
    for (const [key, value] of entries) {
      if (!key || key.length > 80 || RESERVED_KEYS.has(key) || SENSITIVE_KEY.test(key)) return { ok: false, error: `detail key not allowed: ${key.slice(0, 80)}` };
      if (typeof value === 'string') {
        if (value.length > CLIENT_STRING_MAX) return { ok: false, error: `detail string too long: ${key}` };
      } else if (typeof value === 'number') {
        if (!Number.isFinite(value)) return { ok: false, error: `detail number must be finite: ${key}` };
      } else if (typeof value !== 'boolean' && value !== null) {
        return { ok: false, error: `detail value must be a shallow primitive: ${key}` };
      }
      detail[key] = value;
    }
  }
  if (Buffer.byteLength(JSON.stringify(detail)) > CLIENT_DETAIL_MAX_BYTES) return { ok: false, error: 'detail too large' };
  return { ok: true, role, event, detail };
}
