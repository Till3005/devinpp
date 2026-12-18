import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

// ---------- process helpers (zero shell interpolation) ----------

function runAsync(bin: string, args: string[], timeoutMs = 8000): Promise<{ status: number; stdout: string; stderr: string; error: string | null }> {
  return new Promise((resolve) => {
    execFile(bin, args, { encoding: 'utf8', timeout: timeoutMs }, (error, stdout, stderr) => {
      resolve({
        status: error ? (typeof (error as any).code === 'number' ? (error as any).code : 1) : 0,
        stdout: typeof stdout === 'string' ? stdout : '',
        stderr: typeof stderr === 'string' ? stderr : '',
        error: error ? String(error.message ?? error) : null,
      });
    });
  });
}

function which(bin: string): string | null {
  const pathEnv = process.env.PATH ?? '';
  for (const dir of pathEnv.split(':')) {
    if (!dir) continue;
    const candidate = join(dir, bin);
    try {
      if (existsSync(candidate)) return candidate;
    } catch {}
  }
  return null;
}

function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

// ---------- binary discovery ----------

export interface DevinBinaryInfo {
  path: string;
  realPath: string;
  version: string | null;
  source: 'env' | 'user' | 'desktop' | 'path';
}

export interface DevinBinaryDiscovery {
  binaries: DevinBinaryInfo[];
  preferredBinary: string | null;
  hasVersionSkew: boolean;
  skewSummary: string | null;
}

let discoveryCache: { at: number; value: DevinBinaryDiscovery } | null = null;

export async function discoverDevinBinaries(force = false): Promise<DevinBinaryDiscovery> {
  if (!force && discoveryCache && Date.now() - discoveryCache.at < 60_000) return discoveryCache.value;
  const candidates: Array<{ path: string; source: DevinBinaryInfo['source'] }> = [];
  if (process.env.DEVIN_CLI_BIN) candidates.push({ path: process.env.DEVIN_CLI_BIN, source: 'env' });
  candidates.push({ path: join(homedir(), '.local', 'bin', 'devin'), source: 'user' });
  candidates.push({ path: '/Applications/Devin.app/Contents/Resources/app/extensions/windsurf/devin/bin/devin', source: 'desktop' });
  const onPath = which('devin');
  if (onPath) candidates.push({ path: onPath, source: 'path' });

  const existing = candidates.filter((c) => {
    try { return existsSync(c.path); } catch { return false; }
  });
  const probed = await Promise.all(existing.map(async (c) => {
    let realPath = c.path;
    try { realPath = realpathSync(c.path); } catch {}
    const result = await runAsync(c.path, ['--version'], 4000);
    const versionMatch = /(\d+\.\d+\.\d+(?:\.\d+)?)/.exec(result.stdout.trim() || result.stderr.trim());
    const info: DevinBinaryInfo = {
      path: c.path,
      realPath,
      version: versionMatch ? versionMatch[1] : null,
      source: c.source,
    };
    return info;
  }));

  // dedupe by realPath, keeping the first-seen (highest-priority) source
  const seen = new Set<string>();
  const binaries = probed.filter((b) => {
    if (seen.has(b.realPath)) return false;
    seen.add(b.realPath);
    return true;
  });

  const versioned = binaries.filter((b) => b.version);
  let preferredBinary: string | null = null;
  if (versioned.length) {
    preferredBinary = versioned.reduce((best, b) => (compareSemver(b.version!, best.version!) > 0 ? b : best), versioned[0]).path;
  } else if (binaries.length) {
    preferredBinary = binaries[0].path;
  }
  const distinctVersions = [...new Set(versioned.map((b) => b.version))];
  const hasVersionSkew = distinctVersions.length > 1;
  const skewSummary = hasVersionSkew
    ? versioned.map((b) => `${b.source}(${b.path})=${b.version}`).join(' vs ')
    : null;
  const value: DevinBinaryDiscovery = { binaries, preferredBinary, hasVersionSkew, skewSummary };
  discoveryCache = { at: Date.now(), value };
  return value;
}

// ---------- devin config (safe fields only, never secrets) ----------

export interface DevinSafeConfig {
  exists: boolean;
  path: string;
  compactionThresholdTokens: number | null;
  subagentModel: string | null;
  approvalMode: string | null;
  respectWorkspaceTrust: boolean | null;
  themeMode: string | null;
  permissionsAllowCount: number;
}

export function devinConfigPath(configPath?: string): string {
  return configPath ?? process.env.DEVIN_CONFIG_PATH ?? join(homedir(), '.config', 'devin', 'config.json');
}

export function readDevinConfig(configPath?: string): DevinSafeConfig {
  const path = devinConfigPath(configPath);
  let parsed: any = null;
  try {
    if (existsSync(path)) parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    parsed = null;
  }
  const num = parsed?.agent?.compaction_threshold_tokens;
  return {
    exists: parsed != null,
    path,
    compactionThresholdTokens: typeof num === 'number' && Number.isFinite(num) ? num : null,
    subagentModel: typeof parsed?.agent?.subagent_model === 'string' ? parsed.agent.subagent_model : null,
    approvalMode: typeof parsed?.local_tools_approval_mode === 'string' ? parsed.local_tools_approval_mode : null,
    respectWorkspaceTrust: typeof parsed?.devin?.respect_workspace_trust === 'boolean' ? parsed.devin.respect_workspace_trust : null,
    themeMode: typeof parsed?.theme_mode === 'string' ? parsed.theme_mode : null,
    permissionsAllowCount: Array.isArray(parsed?.permissions?.allow) ? parsed.permissions.allow.length : 0,
  };
}

const APPROVAL_MODES = ['normal', 'accept-edits', 'smart', 'bypass'];
const SUBAGENT_MODEL_RE = /^[A-Za-z0-9._:/-]+$/;

export function updateDevinConfig(patch: {
  compactionThresholdTokens?: number | null;
  subagentModel?: string | null;
  approvalMode?: string;
  respectWorkspaceTrust?: boolean;
}, configPath?: string): DevinSafeConfig {
  // strict validation BEFORE touching the file
  if ('compactionThresholdTokens' in patch && patch.compactionThresholdTokens != null) {
    const v = patch.compactionThresholdTokens;
    if (!Number.isInteger(v) || v < 50_000 || v > 500_000) throw new Error('compactionThresholdTokens must be an integer in [50000, 500000] or null');
  }
  if ('subagentModel' in patch && patch.subagentModel != null) {
    const v = patch.subagentModel.trim();
    if (!v || v.length > 120 || !SUBAGENT_MODEL_RE.test(v)) throw new Error('subagentModel must be 1-120 chars of [A-Za-z0-9._:/-] or null');
  }
  if ('approvalMode' in patch && patch.approvalMode != null) {
    if (!APPROVAL_MODES.includes(patch.approvalMode)) throw new Error(`approvalMode must be one of ${APPROVAL_MODES.join('|')}`);
  }
  if ('respectWorkspaceTrust' in patch && patch.respectWorkspaceTrust != null && typeof patch.respectWorkspaceTrust !== 'boolean') {
    throw new Error('respectWorkspaceTrust must be a boolean');
  }

  const path = devinConfigPath(configPath);
  let parsed: any = {};
  try {
    if (existsSync(path)) parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) parsed = {};
  } catch {
    parsed = {};
  }

  if ('compactionThresholdTokens' in patch) {
    parsed.agent = { ...(parsed.agent ?? {}) };
    if (patch.compactionThresholdTokens == null) delete parsed.agent.compaction_threshold_tokens;
    else parsed.agent.compaction_threshold_tokens = patch.compactionThresholdTokens;
  }
  if ('subagentModel' in patch) {
    parsed.agent = { ...(parsed.agent ?? {}) };
    if (patch.subagentModel == null) delete parsed.agent.subagent_model;
    else parsed.agent.subagent_model = patch.subagentModel.trim();
  }
  if ('approvalMode' in patch && patch.approvalMode != null) parsed.local_tools_approval_mode = patch.approvalMode;
  if ('respectWorkspaceTrust' in patch && patch.respectWorkspaceTrust != null) {
    parsed.devin = { ...(parsed.devin ?? {}) };
    parsed.devin.respect_workspace_trust = patch.respectWorkspaceTrust;
  }

  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(parsed, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, path);
  return readDevinConfig(configPath);
}

// ---------- snapshot ----------

export interface CliBridgeSnapshot {
  at: string;
  binaries: DevinBinaryDiscovery;
  daemon: { running: boolean | null; pid: number | null; sessionsLoaded: number | null; raw: string };
  sandbox: { supported: boolean | null; raw: string };
  mcp: { servers: Array<{ name: string; transport?: string; enabled?: boolean; detail: string }>; raw: string };
  rules: { items: Array<{ name: string; kind: string; scope: string; raw: string }>; raw: string };
  plugins: { items: Array<{ id: string; version: string; source: string }>; raw: string };
  doctor: { ok: boolean | null; checks: Array<{ check: string; status: string; detail: string }> };
  config: DevinSafeConfig;
  forwards: CloudForwardInfo[];
  binaryError: string | null;
}

function parseDaemonStatus(raw: string): { running: boolean | null; pid: number | null; sessionsLoaded: number | null } {
  const text = raw.toLowerCase();
  let running: boolean | null = null;
  if (/running|正在运行|online/.test(text)) running = true;
  if (/not running|stopped|offline|未运行/.test(text)) running = false;
  const pidMatch = /pid[:\s]+(\d+)/i.exec(raw);
  const sessionsMatch = /(\d+)\s+sessions?/i.exec(raw);
  return {
    running,
    pid: pidMatch ? Number(pidMatch[1]) : null,
    sessionsLoaded: sessionsMatch ? Number(sessionsMatch[1]) : null,
  };
}

function parseMcpList(raw: string): Array<{ name: string; transport?: string; enabled?: boolean; detail: string }> {
  const servers: Array<{ name: string; transport?: string; enabled?: boolean; detail: string }> = [];
  if (/no mcp servers configured/i.test(raw)) return servers;
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || /^(name|server|[-─═]|configured|mcp servers)/i.test(trimmed)) continue;
    const parts = trimmed.split(/\s{2,}|\t/).map((p) => p.trim()).filter(Boolean);
    if (!parts.length) continue;
    const name = parts[0].replace(/^[*•\s]+/, '');
    if (!name || name.length > 80) continue;
    const rest = parts.slice(1).join(' ');
    const transport = /http/i.test(rest) ? 'http' : /sse/i.test(rest) ? 'sse' : /stdio/i.test(rest) ? 'stdio' : undefined;
    const enabled = /disabled|禁用/i.test(rest) ? false : /enabled|启用/i.test(rest) ? true : undefined;
    servers.push({ name, ...(transport ? { transport } : {}), ...(enabled != null ? { enabled } : {}), detail: trimmed });
  }
  return servers;
}

function parseRulesList(raw: string): Array<{ name: string; kind: string; scope: string; raw: string }> {
  const items: Array<{ name: string; kind: string; scope: string; raw: string }> = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || /^(name|rule|[-─═]|no rules)/i.test(trimmed)) continue;
    const parts = trimmed.split(/\s{2,}|\t/).map((p) => p.trim()).filter(Boolean);
    const name = parts[0];
    if (!name || name.length > 120) continue;
    items.push({ name, kind: parts[1] ?? '', scope: parts[2] ?? '', raw: trimmed });
  }
  return items;
}

function parsePluginsList(raw: string): Array<{ id: string; version: string; source: string }> {
  const items: Array<{ id: string; version: string; source: string }> = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || /^(plugin|id|[-─═]|no plugins|installed plugins)/i.test(trimmed)) continue;
    const atMatch = /^(\S+?)@(\S+)\s*(.*)$/.exec(trimmed);
    if (atMatch) {
      items.push({ id: atMatch[1], version: atMatch[2], source: atMatch[3]?.trim() ?? '' });
      continue;
    }
    const parts = trimmed.split(/\s{2,}|\t/).map((p) => p.trim()).filter(Boolean);
    if (parts.length && parts[0].length <= 120) items.push({ id: parts[0], version: parts[1] ?? '', source: parts.slice(2).join(' ') });
  }
  return items;
}

let snapshotCache: { at: number; value: CliBridgeSnapshot } | null = null;

export async function readCliBridgeSnapshot(opts: { cwd?: string; force?: boolean } = {}): Promise<CliBridgeSnapshot> {
  if (!opts.force && snapshotCache && Date.now() - snapshotCache.at < 10_000) return snapshotCache.value;
  const binaries = await discoverDevinBinaries();
  const bin = binaries.preferredBinary;
  const emptySnapshot = (binaryError: string | null): CliBridgeSnapshot => ({
    at: new Date().toISOString(),
    binaries,
    daemon: { running: null, pid: null, sessionsLoaded: null, raw: '' },
    sandbox: { supported: null, raw: '' },
    mcp: { servers: [], raw: '' },
    rules: { items: [], raw: '' },
    plugins: { items: [], raw: '' },
    doctor: { ok: null, checks: [] },
    config: readDevinConfig(),
    forwards: listCloudForwards(),
    binaryError,
  });
  if (!bin) {
    const snap = emptySnapshot('devin cli binary not found');
    snapshotCache = { at: Date.now(), value: snap };
    return snap;
  }
  const [daemonRes, sandboxRes, mcpRes, rulesRes, pluginsRes, doctorRes] = await Promise.all([
    runAsync(bin, ['daemon', 'status']),
    runAsync(bin, ['sandbox', 'setup']),
    runAsync(bin, ['mcp', 'list']),
    runAsync(bin, ['rules', 'list']),
    runAsync(bin, ['plugins', 'list']),
    runAsync(bin, ['doctor', '--json']),
  ]);
  let doctorParsed: any = null;
  try { doctorParsed = JSON.parse(doctorRes.stdout); } catch {}
  const daemonRaw = (daemonRes.stdout + '\n' + daemonRes.stderr).trim();
  const sandboxRaw = (sandboxRes.stdout + '\n' + sandboxRes.stderr).trim();
  const sandboxText = sandboxRaw.toLowerCase();
  const snap: CliBridgeSnapshot = {
    at: new Date().toISOString(),
    binaries,
    daemon: { ...parseDaemonStatus(daemonRaw), raw: daemonRaw },
    sandbox: {
      supported: /not supported|unsupported|不可用/.test(sandboxText) ? false : /supported|available|ok|ready|支持|out of the box|seatbelt/i.test(sandboxText) ? true : null,
      raw: sandboxRaw,
    },
    mcp: { servers: parseMcpList(mcpRes.stdout), raw: mcpRes.stdout.trim() },
    rules: { items: parseRulesList(rulesRes.stdout), raw: rulesRes.stdout.trim() },
    plugins: { items: parsePluginsList(pluginsRes.stdout), raw: pluginsRes.stdout.trim() },
    doctor: {
      ok: typeof doctorParsed?.ok === 'boolean' ? doctorParsed.ok : null,
      checks: Array.isArray(doctorParsed?.checks)
        ? doctorParsed.checks.map((c: any) => ({ check: String(c?.check ?? c?.name ?? c?.id ?? ''), status: String(c?.status ?? ''), detail: String(c?.detail ?? c?.message ?? '') }))
        : [],
    },
    config: readDevinConfig(),
    forwards: listCloudForwards(),
    binaryError: null,
  };
  snapshotCache = { at: Date.now(), value: snap };
  return snap;
}

// ---------- power actions ----------

const MCP_NAME_RE = /^[A-Za-z0-9._-]{1,80}$/;

async function requireBinary(): Promise<string> {
  const binaries = await discoverDevinBinaries();
  if (!binaries.preferredBinary) throw new Error('devin cli binary not found');
  return binaries.preferredBinary;
}

export async function toggleMcpServer(name: string, enabled: boolean): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  if (!MCP_NAME_RE.test(name)) throw new Error('invalid mcp server name');
  const bin = await requireBinary();
  const result = await runAsync(bin, ['mcp', enabled ? 'enable' : 'disable', name], 10_000);
  snapshotCache = null;
  return { ok: result.status === 0, stdout: result.stdout, stderr: result.stderr };
}

export async function addMcpServer(input: { name: string; transport: 'http' | 'sse' | 'stdio'; url?: string; command?: string; args?: string[] }): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  if (!MCP_NAME_RE.test(input.name)) throw new Error('invalid mcp server name');
  if (!['http', 'sse', 'stdio'].includes(input.transport)) throw new Error('transport must be http|sse|stdio');
  const bin = await requireBinary();
  const args = ['mcp', 'add', input.name];
  if (input.transport === 'stdio') {
    const command = String(input.command ?? '').trim();
    if (!command || command.length > 500) throw new Error('stdio transport requires a non-empty command');
    args.push('--transport', 'stdio', command, ...(Array.isArray(input.args) ? input.args.map((a) => String(a)).slice(0, 30) : []));
  } else {
    const url = String(input.url ?? '').trim();
    if (!/^https?:\/\//.test(url) || url.length > 500) throw new Error(`${input.transport} transport requires a valid http(s) url`);
    args.push('--transport', input.transport, '--url', url);
  }
  const result = await runAsync(bin, args, 10_000);
  snapshotCache = null;
  return { ok: result.status === 0, stdout: result.stdout, stderr: result.stderr };
}

export async function removeMcpServer(name: string): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  if (!MCP_NAME_RE.test(name)) throw new Error('invalid mcp server name');
  const bin = await requireBinary();
  const result = await runAsync(bin, ['mcp', 'remove', name], 10_000);
  snapshotCache = null;
  return { ok: result.status === 0, stdout: result.stdout, stderr: result.stderr };
}

export async function controlDevinDaemon(action: 'start' | 'stop'): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  if (!['start', 'stop'].includes(action)) throw new Error('action must be start|stop');
  const bin = await requireBinary();
  const result = await runAsync(bin, ['daemon', action], 15_000);
  snapshotCache = null;
  return { ok: result.status === 0, stdout: result.stdout, stderr: result.stderr };
}

export async function runPluginsOp(action: 'update' | 'prune'): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  if (!['update', 'prune'].includes(action)) throw new Error('action must be update|prune');
  const bin = await requireBinary();
  const result = await runAsync(bin, ['plugins', action], 30_000);
  snapshotCache = null;
  return { ok: result.status === 0, stdout: result.stdout, stderr: result.stderr };
}

// ---------- managed cloud port forwards ----------

export interface CloudForwardInfo {
  id: string;
  session: string;
  localPort: number;
  remotePort: number;
  pid: number | null;
  startedAt: string;
  status: 'running' | 'exited';
  url: string;
  lastLine: string;
}

const forwards = new Map<string, { child: ChildProcess; info: CloudForwardInfo }>();
let forwardCounter = 0;

const SESSION_RE = /^[A-Za-z0-9._:/-]{3,160}$/;

export async function startCloudForward(input: { session: string; localPort: number; remotePort: number }): Promise<CloudForwardInfo> {
  const session = String(input.session ?? '');
  if (!SESSION_RE.test(session)) throw new Error('invalid session id');
  const localPort = Number(input.localPort);
  const remotePort = Number(input.remotePort);
  if (!Number.isInteger(localPort) || localPort < 1024 || localPort > 65535) throw new Error('localPort must be an integer in [1024, 65535]');
  if (!Number.isInteger(remotePort) || remotePort < 1024 || remotePort > 65535) throw new Error('remotePort must be an integer in [1024, 65535]');
  const bin = await requireBinary();
  for (const entry of forwards.values()) {
    if (entry.info.status === 'running' && entry.info.localPort === localPort) {
      throw new Error(`local port ${localPort} already forwarded (session ${entry.info.session})`);
    }
  }
  const id = `fw-${Date.now().toString(36)}-${++forwardCounter}`;
  const child = spawn(bin, ['forward', session, `${localPort}:${remotePort}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  const info: CloudForwardInfo = {
    id,
    session,
    localPort,
    remotePort,
    pid: child.pid ?? null,
    startedAt: new Date().toISOString(),
    status: 'running',
    url: `http://127.0.0.1:${localPort}`,
    lastLine: '',
  };
  const record = { child, info };
  forwards.set(id, record);
  let tail = '';
  const onData = (chunk: Buffer | string) => {
    tail = (tail + chunk.toString()).slice(-4096);
    const linesOut = tail.split('\n').map((l) => l.trim()).filter(Boolean);
    if (linesOut.length) info.lastLine = linesOut[linesOut.length - 1].slice(0, 300);
  };
  child.stdout?.on('data', onData);
  child.stderr?.on('data', onData);
  child.on('exit', () => {
    info.status = 'exited';
    info.pid = null;
  });
  child.on('error', () => {
    info.status = 'exited';
    info.pid = null;
  });
  return { ...info };
}

export function stopCloudForward(id: string): boolean {
  const record = forwards.get(id);
  if (!record) return false;
  if (record.info.status === 'running') {
    try { record.child.kill('SIGTERM'); } catch {}
    record.info.status = 'exited';
    record.info.pid = null;
  }
  return true;
}

export function listCloudForwards(): CloudForwardInfo[] {
  return [...forwards.values()].map((r) => ({ ...r.info }));
}

export function stopAllCloudForwards(): number {
  let stopped = 0;
  for (const record of forwards.values()) {
    if (record.info.status === 'running') {
      try { record.child.kill('SIGTERM'); stopped++; } catch {}
      record.info.status = 'exited';
      record.info.pid = null;
    }
  }
  return stopped;
}
