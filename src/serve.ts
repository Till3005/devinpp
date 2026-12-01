import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, existsSync, readdirSync, openSync, closeSync } from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectAuthed } from './actions.ts';
import { readEvents } from './ledger.ts';
import { usageFrom, stoppedStats, type NormalizedEvent } from './events.ts';
import { detectAlerts } from './detectors.ts';
import { CdpInjector } from './injector.ts';
import { loadPolicy, savePolicy, type PolicyMode } from './policy.ts';
import { DatabaseSync } from 'node:sqlite';

const srcDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(srcDir);
const ledgerDir = join(repoRoot, '.devinpp');
const uiHtml = readFileSync(join(srcDir, 'ui', 'index.html'), 'utf8');

const watchers = new Map<string, ChildProcess>();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let listCache: { at: number; sessions: any[]; error?: string } = { at: 0, sessions: [] };

function summarizeData(events: NormalizedEvent[], watchingLive = false) {
  const usages = events.filter((e) => e.type === 'usage').map(usageFrom);
  const stops = events.filter((e) => e.type === 'agent_stopped').map(stoppedStats);
  const lastUsage = usages.at(-1);
  const lastStop = stops.at(-1);
  return {
    events: events.length,
    ctx: lastUsage ? { used: lastUsage.used, size: lastUsage.size, input: lastUsage.inputTokens, output: lastUsage.outputTokens, cache: lastUsage.cachedReadTokens ?? lastStop?.cachedInputTokens ?? 0 } : null,
    turn: lastStop ? { model: lastStop.modelLabel, ttftMs: lastStop.ttftMs, tps: lastStop.tokensPerSec, cause: lastStop.cause } : null,
    alerts: detectAlerts(events).filter((a) => a.kind !== 'stall' || watchingLive).map((a) => ({ severity: a.severity, kind: a.kind, message: a.message })),
    cost: costFrom(events),
    lastAt: events.at(-1)?.at ?? null,
  };
}

function costFrom(events: NormalizedEvent[]) {
  for (let i = events.length - 1; i >= 0; i--) {
    const d: any = events[i].data;
    const acu = d?.['cognition.ai/totalAcuCost'] ?? d?._meta?.['cognition.ai/totalAcuCost'] ?? d?.totalAcuCost;
    const credit = d?.['cognition.ai/totalCreditCost'] ?? d?._meta?.['cognition.ai/totalCreditCost'] ?? d?.totalCreditCost;
    if (acu !== undefined || credit !== undefined) return { acu: acu ?? 0, credit: credit ?? 0 };
  }
  return null;
}

function localSessions(): any[] {
  try {
    const dbPath = join(process.env.HOME ?? '', '.local/share/devin/cli/sessions.db');
    if (!existsSync(dbPath)) return [];
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare(
      `SELECT s.id, s.title, s.model, s.created_at, s.last_activity_at, s.hidden,
              (SELECT MAX(CAST(json_extract(m.metadata, '$.num_tokens_preceding') AS INTEGER)) FROM message_nodes m WHERE m.session_id = s.id) AS tokens,
              (SELECT COUNT(DISTINCT json_extract(m2.chat_message, '$.message_id')) FROM message_nodes m2 WHERE m2.session_id = s.id AND json_extract(m2.metadata, '$.is_system_prefix') IS NOT 1) AS turns,
              (SELECT MIN(m3.created_at) FROM message_nodes m3 WHERE m3.session_id = s.id) AS first_at,
              (SELECT MAX(m4.created_at) FROM message_nodes m4 WHERE m4.session_id = s.id) AS last_node_at
       FROM sessions s WHERE s.hidden = 0 ORDER BY s.last_activity_at DESC LIMIT 20`
    ).all() as any[];
    db.close();
    return rows.map((r) => {
      const spanSec = Math.max(1, (r.last_node_at ?? r.created_at) - (r.first_at ?? r.created_at));
      const tokensPerMin = r.tokens && spanSec > 30 ? Math.round((r.tokens / spanSec) * 60) : null;
      return { ...r, kind: 'local', tokensPerMin, durationSec: spanSec };
    });
  } catch {
    return [];
  }
}

function ledgerSessions() {
  if (!existsSync(ledgerDir)) return [];
  return readdirSync(ledgerDir).filter((f) => f.endsWith('.jsonl')).map((f) => f.replace(/\.jsonl$/, ''));
}

async function liveSessions() {
  if (Date.now() - listCache.at < 15_000) return listCache;
  try {
    const client = await connectAuthed({});
    try {
      const res: any = await client.sessionList();
      const raw = Array.isArray(res) ? res : res?.sessions ?? [];
      listCache = { at: Date.now(), sessions: raw };
    } finally {
      client.dispose();
    }
  } catch (e) {
    listCache = { at: Date.now(), sessions: [], error: e instanceof Error ? e.message : String(e) };
  }
  return listCache;
}

async function state() {
  const live = await liveSessions();
  const ids = new Set<string>([...ledgerSessions()]);
  for (const s of live.sessions) ids.add(String((s as any).sessionId ?? (s as any).id ?? (s as any).name));
  const sessions = [...ids].filter(Boolean).map((id) => {
    const path = join(ledgerDir, `${id}.jsonl`);
    const events = existsSync(path) ? readEvents(path) : [];
    return {
      id,
      watching: watchers.has(id),
      live: live.sessions.some((s: any) => String(s.sessionId ?? s.id ?? s.name) === id),
      ...summarizeData(events, watchers.has(id)),
    };
  });
  return { sessions, locals: localSessions(), liveError: live.error, port: PORT, policy: loadPolicy() };
}

function json(res: ServerResponse, data: any, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify(data));
}

function usageReport() {
  const out: any[] = [];
  for (const id of ledgerSessions()) {
    const path = join(ledgerDir, `${id}.jsonl`);
    const events = readEvents(path);
    const usages = events.filter((e) => e.type === 'usage').map(usageFrom);
    const stops = events.filter((e) => e.type === 'agent_stopped').map(stoppedStats);
    const last = usages.at(-1);
    const cost = costFrom(events);
    const days: Record<string, { events: number; tokens: number }> = {};
    for (const e of events) {
      const day = (e.at ?? '').slice(0, 10);
      if (!day) continue;
      days[day] ??= { events: 0, tokens: 0 };
      days[day].events += 1;
    }
    if (last) {
      const day = (events.at(-1)?.at ?? '').slice(0, 10);
      if (day && days[day]) days[day].tokens = last.used ?? 0;
    }
    out.push({
      id,
      model: stops.at(-1)?.modelLabel ?? null,
      input: last?.inputTokens ?? 0,
      output: last?.outputTokens ?? 0,
      cache: last?.cachedReadTokens ?? stops.at(-1)?.cachedInputTokens ?? 0,
      ctxUsed: last?.used ?? 0,
      turns: stops.length,
      cost,
      days,
      ttftMs: stops.at(-1)?.ttftMs ?? null,
      tps: stops.at(-1)?.tokensPerSec ?? null,
    });
  }
  return { sessions: out, generatedAt: new Date().toISOString() };
}

export const PORT = Number(process.env.DEVINPP_PORT ?? 3426);

export function serve() {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
    try {
      if (url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(uiHtml);
      }
      if (url.pathname === '/api/state') return json(res, await state());
      if (url.pathname === '/api/usage') return json(res, usageReport());
      if (url.pathname === '/api/policy') {
        if (req.method === 'POST') {
          let body = '';
          for await (const chunk of req) body += chunk;
          const patch = JSON.parse(body || '{}');
          const policy = loadPolicy();
          if (patch.mode && ['off', 'warn', 'enforce'].includes(patch.mode)) policy.mode = patch.mode as PolicyMode;
          if (typeof patch.masterSwitch === 'boolean') policy.masterSwitch = patch.masterSwitch;
          savePolicy(policy);
          return json(res, { ok: true, policy });
        }
        return json(res, loadPolicy());
      }

      if (url.pathname === '/api/events') {
        const id = url.searchParams.get('session') ?? '';
        const path = join(ledgerDir, `${id}.jsonl`);
        if (!existsSync(path)) return json(res, { events: [] });
        return json(res, { events: readEvents(path).slice(-40) });
      }
      if (url.pathname === '/api/watch' && req.method === 'POST') {
        const id = url.searchParams.get('session') ?? '';
        if (!id) return json(res, { error: 'missing session' }, 400);
        if (watchers.has(id)) return json(res, { ok: true, already: true });
        const outPath = join(ledgerDir, `${id}.jsonl`);
        const logPath = join(ledgerDir, `${id}.watch.log`);
        const logFd = openSync(logPath, 'w');
        const childArgs = [join(srcDir, 'cli.ts'), 'watch', id, `--out=${outPath}`];
        if (url.searchParams.get('force') === '1') childArgs.push('--force');
        const child = spawn(process.execPath, childArgs, { detached: true, stdio: ['ignore', logFd, logFd] });
        closeSync(logFd);
        child.on('exit', () => watchers.delete(id));
        child.unref();
        watchers.set(id, child);
        for (let i = 0; i < 40; i++) {
          if (existsSync(logPath) && readFileSync(logPath, 'utf8').includes(`watching ${id}`)) return json(res, { ok: true });
          if (child.exitCode !== null || child.signalCode !== null) {
            const tail = existsSync(logPath) ? readFileSync(logPath, 'utf8').trim().split('\n').at(-1) : '';
            return json(res, { error: tail || 'watch exited before attaching' }, 500);
          }
          await sleep(200);
        }
        return json(res, { ok: true, pending: true });
      }
      if (url.pathname === '/api/unwatch' && req.method === 'POST') {
        const id = url.searchParams.get('session') ?? '';
        watchers.get(id)?.kill();
        watchers.delete(id);
        return json(res, { ok: true });
      }
      json(res, { error: 'not found' }, 404);
    } catch (e) {
      json(res, { error: e instanceof Error ? e.message : String(e) }, 500);
    }
  });
  const injector = new CdpInjector(Number(process.env.DEVINPP_CDP_PORT ?? 9222), () => state());
  injector.start();
  server.listen(PORT, '127.0.0.1', () => console.log(`devinpp daemon: http://127.0.0.1:${PORT} (cdp injector: ${injector.state})`));
}
