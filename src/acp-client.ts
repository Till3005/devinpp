import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadFeatures } from './features.ts';

export type Json = any;
export type AcpAgentType = 'default' | 'review' | 'codemap' | 'summarizer';

export interface AcpConnectOptions {
  agentType?: AcpAgentType;
  model?: string;
  refusalFallback?: string[];
}

export interface ServerRequest {
  id: Json;
  method: string;
  params: Json;
}

export interface ClientOptions {
  bin?: string;
  onNotification?: (method: string, params: Json) => void;
  onMessage?: (message: Json) => void;
  // agent -> client requests (session/request_permission, fs/*, terminal/*).
  // Return the result object, or throw/return undefined to reply -32601.
  onServerRequest?: (req: ServerRequest) => Promise<Json>;
  onStderrLine?: (line: string) => void;
}

const BIN_CANDIDATES = [
  process.env.DEVIN_BIN,
  'devin',
  '/Applications/Devin.app/Contents/Resources/app/extensions/windsurf/devin/bin/devin',
].filter(Boolean) as string[];

export class AcpClient {
  #proc!: ChildProcessWithoutNullStreams;
  #nextId = 0;
  #pending = new Map<Json, { resolve: (v: Json) => void; reject: (e: Error) => void }>();
  #buf = '';
  #opts: ClientOptions;
  #taps = new Set<(method: string, params: Json) => void>();
  closed = false;

  // extra notification subscribers; returns unsubscribe fn
  tap(fn: (method: string, params: Json) => void): () => void {
    this.#taps.add(fn);
    return () => this.#taps.delete(fn);
  }

  constructor(opts: ClientOptions = {}) {
    this.#opts = opts;
  }

  connect(bin?: string, opts: AcpConnectOptions = {}): this {
    const resolved = this.#findBin(bin ? [bin] : BIN_CANDIDATES);
    const args = loadFeatures().officialDaemon ? ['--process-model=daemon', '--permission-mode=smart', 'acp'] : ['--permission-mode=smart', 'acp'];
    if (opts.agentType && opts.agentType !== 'default') args.push('--agent-type', opts.agentType);
    if (opts.model && opts.model.trim()) args.push('--model', opts.model.trim());
    const refusalFallback = [...new Set((opts.refusalFallback ?? []).map((item) => String(item).trim()).filter(Boolean))].slice(0, 8);
    this.#proc = spawn(resolved, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...(refusalFallback.length ? { DEVIN_REFUSAL_FALLBACK: refusalFallback.join(',') } : {}),
      },
    });

    this.#proc.stdout.on('data', (d) => this.#onData(d));
    let errBuf = '';
    this.#proc.stderr.on('data', (d) => {
      errBuf += d.toString();
      let i;
      while ((i = errBuf.indexOf('\n')) >= 0) {
        this.#opts.onStderrLine?.(errBuf.slice(0, i));
        errBuf = errBuf.slice(i + 1);
      }
    });
    this.#proc.on('error', (e) => {
      this.closed = true;
      for (const p of this.#pending.values()) p.reject(e);
      this.#pending.clear();
    });
    this.#proc.on('exit', (code) => {
      this.closed = true;
      const err = new Error(`devin acp exited (code ${code})`);
      for (const p of this.#pending.values()) p.reject(err);
      this.#pending.clear();
    });
    return this;
  }

  #findBin(candidates: string[]): string {
    for (const c of candidates) {
      if (c.includes('/')) {
        if (existsSync(c)) return c;
      } else {
        for (const dir of (process.env.PATH ?? '').split(':')) {
          const p = join(dir, c);
          if (existsSync(p)) return p;
        }
      }
    }
    throw new Error(`devin binary not found; tried: ${candidates.join(', ')}`);
  }

  #onData(d: Buffer) {
    this.#buf += d.toString();
    let i;
    while ((i = this.#buf.indexOf('\n')) >= 0) {
      const line = this.#buf.slice(0, i).trim();
      this.#buf = this.#buf.slice(i + 1);
      if (!line) continue;
      let m: Json;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      this.#dispatch(m);
    }
  }

  #dispatch(m: Json) {
    this.#opts.onMessage?.(m);
    if (m.id !== undefined && (m.result !== undefined || m.error !== undefined)) {
      const p = this.#pending.get(m.id);
      if (p) {
        this.#pending.delete(m.id);
        if (m.error) p.reject(new Error(`${m.error.code}: ${m.error.message}`));
        else p.resolve(m.result);
      }
      return;
    }
    if (m.method && m.id !== undefined) {
      this.#handleServerRequest(m as ServerRequest);
      return;
    }
    if (m.method) {
      this.#opts.onNotification?.(m.method, m.params);
      for (const fn of this.#taps) fn(m.method, m.params);
    }
  }

  async #handleServerRequest(req: ServerRequest) {
    let res: Json;
    try {
      res = (await this.#opts.onServerRequest?.(req)) ?? { jsonrpc: '2.0', id: req.id, error: { code: -32601, message: `Method not implemented: ${req.method}` } };
      if (res.jsonrpc === '2.0') this.#send(res);
      else this.#send({ jsonrpc: '2.0', id: req.id, result: res });
    } catch (e) {
      this.#send({ jsonrpc: '2.0', id: req.id, error: { code: -32603, message: String(e) } });
    }
  }

  #send(msg: Json) {
    this.#proc.stdin.write(JSON.stringify(msg) + '\n');
  }

  request(method: string, params?: Json): Promise<Json> {
    const id = this.#nextId++;
    this.#send({ jsonrpc: '2.0', id, method, params: params ?? {} });
    return new Promise((resolve, reject) => this.#pending.set(id, { resolve, reject }));
  }

  notify(method: string, params?: Json) {
    this.#send({ jsonrpc: '2.0', method, params: params ?? {} });
  }

  flush() {
    return new Promise<void>((resolve, reject) => {
      this.#proc.stdin.write('', (error) => error ? reject(error) : resolve());
    });
  }

  // ---- ACP surface ----

  initialize(clientInfo: { name: string; version: string }, capabilities: Json = {}) {
    return this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: capabilities,
      clientInfo,
    });
  }

  authenticate(methodId = 'devin-browser', meta?: Json) {
    return this.request('authenticate', { methodId, ...(meta ? { _meta: meta } : {}) });
  }

  sessionNew(cwd: string, mcpServers: Json[] = []) {
    return this.request('session/new', { cwd, mcpServers });
  }

  sessionList(cwd?: string) {
    return this.request('session/list', cwd ? { cwd } : {});
  }

  sessionLoad(sessionId: string, cwd: string, mcpServers: Json[] = []) {
    return this.request('session/load', { sessionId, cwd, mcpServers });
  }

  setConfigOption(sessionId: string, configId: string, value: string) {
    return this.request('session/set_config_option', { sessionId, configId, value });
  }

  closeSession(sessionId: string, opts: { force?: boolean } = {}) {
    return this.request('session/close', {
      sessionId,
      ...(opts.force ? { _meta: { 'cognition.ai/force': true } } : {}),
    });
  }

  deleteSession(sessionId: string) {
    return this.request('session/delete', { sessionId });
  }

  renameSession(sessionId: string, title: string) {
    return this.request('_cognition.ai/session/rename', { sessionId, title });
  }

  prompt(sessionId: string, text: string) {
    return this.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text }],
    });
  }

  cancel(sessionId: string) {
    return this.notify('session/cancel', { sessionId });
  }

  dispose() {
    if (!this.closed) this.#proc.kill();
  }
}
