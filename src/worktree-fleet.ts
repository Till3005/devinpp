import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { devinppDataDir } from './state-paths.ts';
import { basename, join } from 'node:path';
import { redactHookSecrets } from './live-hooks.ts';

export type FleetRunStatus = 'creating' | 'running' | 'verifying' | 'completed' | 'failed' | 'removed';

export interface FleetDiffSummary {
  filesChanged: number;
  insertions: number;
  deletions: number;
  dirtyFiles: string[];
  diffStat: string | null;
}

export interface FleetVerifySummary {
  command: string;
  ok: boolean;
  exitCode: number;
  durationMs: number;
  outputTail: string | null;
  ranAt: string;
}

export interface FleetRun {
  id: string;
  groupId: string | null;
  name: string;
  repoRoot: string;
  baseRef: string;
  baseSha: string;
  branch: string;
  worktreePath: string;
  modelId: string | null;
  prompt: string;
  verifyCommand: string | null;
  turnId: string | null;
  sessionId: string | null;
  status: FleetRunStatus;
  createdAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  diff: FleetDiffSummary;
  verify: FleetVerifySummary | null;
  lastSnippet: string | null;
  error: string | null;
}

export type FleetTurnExecutor = (opts: {
  cwd: string;
  prompt: string;
  modelId: string | null;
  runId: string;
}) => Promise<{
  turnId?: string | null;
  sessionId?: string | null;
  status: 'completed' | 'failed' | 'cancelled';
  lastSnippet?: string | null;
  error?: string | null;
}>;

const RUN_ID_PATTERN = /^flt_[a-f0-9]{12,32}$/;
const STATUSES: FleetRunStatus[] = ['creating', 'running', 'verifying', 'completed', 'failed', 'removed'];

export function fleetDir() {
  return process.env.DEVINPP_FLEET_DIR ?? join(devinppDataDir(), 'fleet');
}

export function fleetWorktreesRoot() {
  return process.env.DEVINPP_WORKTREES_DIR ?? join(homedir(), '.local', 'share', 'devinpp', 'worktrees');
}

function statusError(message: string, statusCode: number) {
  const error = new Error(message);
  (error as any).statusCode = statusCode;
  return error;
}

function git(cwd: string, args: string[], timeout = 5000): any {
  try {
    return spawnSync('git', args, { cwd, timeout, encoding: 'utf8', maxBuffer: 512 * 1024 });
  } catch (error) {
    return { status: -1, stdout: '', stderr: error instanceof Error ? error.message : String(error), error };
  }
}

function gitStdout(cwd: string, args: string[], timeout = 5000): string | null {
  const result = git(cwd, args, timeout);
  return result.status === 0 ? String(result.stdout ?? '').replace(/\r?\n$/, '') : null;
}

export function resolveGitRepoRoot(cwd: string, baseRef?: string | null): { repoRoot: string; baseRef: string; baseSha: string } {
  const repoRoot = gitStdout(cwd, ['rev-parse', '--show-toplevel']);
  if (!repoRoot) throw statusError(`not a git repository: ${cwd}`, 400);
  const requestedRef = typeof baseRef === 'string' && baseRef.trim() ? baseRef.trim() : 'HEAD';
  const baseSha = gitStdout(repoRoot, ['rev-parse', '--verify', `${requestedRef}^{commit}`]);
  if (!baseSha || !/^[a-f0-9]{40}$/i.test(baseSha)) throw statusError(`git ref does not resolve to a commit: ${requestedRef}`, 400);
  return { repoRoot, baseRef: requestedRef, baseSha };
}

function emptyDiff(): FleetDiffSummary {
  return { filesChanged: 0, insertions: 0, deletions: 0, dirtyFiles: [], diffStat: null };
}

function porcelainPath(line: string) {
  if (!line) return null;
  const raw = line.slice(3).trim();
  if (!raw) return null;
  const renameTarget = raw.split(' -> ').at(-1) ?? raw;
  return renameTarget.replace(/^"|"$/g, '');
}

export function inspectWorktreeDiff(worktreePath: string, baseSha?: string): FleetDiffSummary {
  if (!existsSync(worktreePath)) return emptyDiff();
  const base = typeof baseSha === 'string' && baseSha.trim() ? baseSha.trim() : 'HEAD';
  const statusText = gitStdout(worktreePath, ['status', '--porcelain=v1']);
  if (statusText == null) return emptyDiff();
  const statusLines = statusText ? statusText.split('\n').filter(Boolean) : [];
  const untrackedText = gitStdout(worktreePath, ['ls-files', '--others', '--exclude-standard']) ?? '';
  const allUntrackedFiles = untrackedText ? untrackedText.split('\n').filter(Boolean) : [];
  const untrackedFiles = allUntrackedFiles.slice(0, 100);
  const trackedDirtyFiles = statusLines.filter((line) => !line.startsWith('??')).map(porcelainPath).filter((path): path is string => Boolean(path));
  const dirtyFiles = [...new Set([...trackedDirtyFiles, ...untrackedFiles])].slice(0, 100);
  const untrackedCount = allUntrackedFiles.length;
  const numstatText = gitStdout(worktreePath, ['diff', '--numstat', base]) ?? '';
  let trackedFiles = 0;
  let insertions = 0;
  let deletions = 0;
  for (const line of numstatText.split('\n')) {
    const match = line.match(/^(\d+|-)\s+(\d+|-)\s+(.+)$/);
    if (!match) continue;
    trackedFiles += 1;
    if (match[1] !== '-') insertions += Number(match[1]);
    if (match[2] !== '-') deletions += Number(match[2]);
  }
  const stat = gitStdout(worktreePath, ['diff', '--stat', base]);
  return {
    filesChanged: trackedFiles + untrackedCount,
    insertions,
    deletions,
    dirtyFiles,
    diffStat: stat ? stat.slice(0, 2000) : null,
  };
}

export function readWorktreePatch(worktreePath: string, baseSha?: string, maxChars = 60_000): string {
  if (!existsSync(worktreePath)) return '';
  const base = typeof baseSha === 'string' && baseSha.trim() ? baseSha.trim() : 'HEAD';
  const patch = gitStdout(worktreePath, ['diff', base]) ?? '';
  const untrackedText = gitStdout(worktreePath, ['ls-files', '--others', '--exclude-standard']) ?? '';
  const untracked = untrackedText ? untrackedText.split('\n').filter(Boolean).slice(0, 100) : [];
  const combined = patch + (untracked.length ? `${patch ? '\n\n' : ''}--- Untracked files ---\n${untracked.join('\n')}\n` : '');
  const limit = Number.isFinite(maxChars) ? Math.max(1, Math.min(200_000, Math.floor(maxChars))) : 60_000;
  return combined.slice(0, limit);
}

export function runWorktreeVerify(worktreePath: string, command: string, timeoutSec = 90): FleetVerifySummary {
  const timeout = Number.isFinite(timeoutSec) ? Math.max(5, Math.min(300, Math.round(timeoutSec))) : 90;
  const startedMs = Date.now();
  const ranAt = new Date(startedMs).toISOString();
  try {
    const result = spawnSync('sh', ['-lc', command], {
      cwd: worktreePath,
      timeout: timeout * 1000,
      maxBuffer: 512 * 1024,
      encoding: 'utf8',
    });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? `\n${result.error.message}` : ''}`;
    const redacted = redactHookSecrets(output).slice(-1500);
    const timedOut = (result as any).timedOut === true || (result.error as any)?.code === 'ETIMEDOUT' || (result.error as any)?.code === 'TIMEOUT';
    const exitCode = typeof result.status === 'number' ? result.status : timedOut ? 124 : -1;
    return {
      command,
      ok: result.status === 0 && !timedOut,
      exitCode,
      durationMs: Date.now() - startedMs,
      outputTail: redacted || null,
      ranAt,
    };
  } catch (error) {
    return {
      command,
      ok: false,
      exitCode: -1,
      durationMs: Date.now() - startedMs,
      outputTail: redactHookSecrets(error instanceof Error ? error.message : String(error)).slice(-1500),
      ranAt,
    };
  }
}

function nullableString(value: unknown, max = 4000) {
  return typeof value === 'string' && value ? value.slice(0, max) : null;
}

function finiteNumber(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function validDiff(value: any): FleetDiffSummary {
  return {
    filesChanged: finiteNumber(value?.filesChanged),
    insertions: finiteNumber(value?.insertions),
    deletions: finiteNumber(value?.deletions),
    dirtyFiles: Array.isArray(value?.dirtyFiles) ? value.dirtyFiles.filter((item: unknown) => typeof item === 'string').slice(0, 100) : [],
    diffStat: nullableString(value?.diffStat, 4000),
  };
}

function validVerify(value: any): FleetVerifySummary | null {
  if (!value || typeof value !== 'object' || typeof value.command !== 'string') return null;
  return {
    command: value.command,
    ok: value.ok === true,
    exitCode: finiteNumber(value.exitCode),
    durationMs: finiteNumber(value.durationMs),
    outputTail: nullableString(value.outputTail, 2000),
    ranAt: typeof value.ranAt === 'string' ? value.ranAt : new Date(0).toISOString(),
  };
}

function validRun(value: any): FleetRun | null {
  if (!value || typeof value !== 'object' || !RUN_ID_PATTERN.test(String(value.id ?? ''))) return null;
  if (!STATUSES.includes(value.status)) return null;
  if (typeof value.repoRoot !== 'string' || typeof value.worktreePath !== 'string' || typeof value.branch !== 'string') return null;
  return {
    id: String(value.id),
    groupId: nullableString(value.groupId, 100),
    name: typeof value.name === 'string' && value.name ? value.name : String(value.id),
    repoRoot: value.repoRoot,
    baseRef: typeof value.baseRef === 'string' && value.baseRef ? value.baseRef : 'HEAD',
    baseSha: typeof value.baseSha === 'string' ? value.baseSha : '',
    branch: value.branch,
    worktreePath: value.worktreePath,
    modelId: nullableString(value.modelId, 200),
    prompt: typeof value.prompt === 'string' ? value.prompt : '',
    verifyCommand: nullableString(value.verifyCommand, 1000),
    turnId: nullableString(value.turnId, 200),
    sessionId: nullableString(value.sessionId, 200),
    status: value.status,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : new Date(0).toISOString(),
    finishedAt: nullableString(value.finishedAt, 100),
    durationMs: typeof value.durationMs === 'number' && Number.isFinite(value.durationMs) ? value.durationMs : null,
    diff: validDiff(value.diff),
    verify: validVerify(value.verify),
    lastSnippet: nullableString(value.lastSnippet, 1000),
    error: nullableString(value.error, 2000),
  };
}

function copyRun(run: FleetRun): FleetRun {
  return {
    ...run,
    diff: { ...run.diff, dirtyFiles: [...run.diff.dirtyFiles] },
    verify: run.verify ? { ...run.verify } : null,
  };
}

function runsPath(dir: string) {
  return join(dir, 'runs.json');
}

function readRuns(dir: string): FleetRun[] {
  try {
    const parsed = JSON.parse(readFileSync(runsPath(dir), 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.map(validRun).filter((run): run is FleetRun => Boolean(run));
  } catch {
    return [];
  }
}

function writeRuns(dir: string, runs: FleetRun[]) {
  mkdirSync(dir, { recursive: true });
  const ordered = runs
    .map(copyRun)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, 100);
  const target = runsPath(dir);
  const temporary = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(temporary, JSON.stringify(ordered, null, 2), { mode: 0o600 });
  renameSync(temporary, target);
}

function slugify(value: string | null | undefined, fallback: string, maxChars = 28) {
  const slug = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, maxChars)
    .replace(/^-+|-+$/g, '');
  return slug || fallback;
}

function cleanName(value: string | null | undefined, fallback: string) {
  const clean = String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return clean || fallback;
}

function cleanNullable(value: string | null | undefined, maxChars: number) {
  const clean = String(value ?? '').trim();
  return clean ? clean.slice(0, maxChars) : null;
}

export class WorktreeFleet {
  #dir: string;
  #worktreesRoot: string;
  #turnExecutor?: FleetTurnExecutor;
  #onChange?: (run: FleetRun) => void;
  #runs = new Map<string, FleetRun>();

  constructor(opts: {
    dir?: string;
    worktreesRoot?: string;
    turnExecutor?: FleetTurnExecutor;
    onChange?: (run: FleetRun) => void;
  } = {}) {
    this.#dir = opts.dir ?? fleetDir();
    this.#worktreesRoot = opts.worktreesRoot ?? fleetWorktreesRoot();
    this.#turnExecutor = opts.turnExecutor;
    this.#onChange = opts.onChange;
  }

  #emit(run: FleetRun) {
    this.#onChange?.(copyRun(run));
  }

  #persist(run: FleetRun) {
    this.#runs.set(run.id, copyRun(run));
    const runs = readRuns(this.#dir).filter((item) => item.id !== run.id);
    runs.push(copyRun(run));
    writeRuns(this.#dir, runs);
    this.#emit(run);
  }

  async #execute(run: FleetRun, executor: FleetTurnExecutor | undefined) {
    const startedMs = Date.now();
    let turnSucceeded = true;
    try {
      if (executor) {
        const result = await executor({ cwd: run.worktreePath, prompt: run.prompt, modelId: run.modelId, runId: run.id });
        run.turnId = cleanNullable(result?.turnId, 200);
        run.sessionId = cleanNullable(result?.sessionId, 200);
        run.lastSnippet = cleanNullable(result?.lastSnippet, 1000);
        run.error = cleanNullable(result?.error, 2000);
        turnSucceeded = result?.status === 'completed';
        if (!turnSucceeded && !run.error) run.error = `turn ${result?.status ?? 'failed'}`;
      }
    } catch (error) {
      turnSucceeded = false;
      run.error = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
    }
    run.diff = inspectWorktreeDiff(run.worktreePath, run.baseSha);
    if (turnSucceeded && run.verifyCommand) {
      run.status = 'verifying';
      this.#persist(run);
      run.verify = runWorktreeVerify(run.worktreePath, run.verifyCommand);
      run.diff = inspectWorktreeDiff(run.worktreePath, run.baseSha);
    }
    run.status = turnSucceeded ? 'completed' : 'failed';
    run.finishedAt = new Date().toISOString();
    run.durationMs = Date.now() - startedMs;
    this.#persist(run);
  }

  #prepareRun(opts: {
    resolved: { repoRoot: string; baseRef: string; baseSha: string };
    name?: string | null;
    modelId?: string | null;
    prompt: string;
    verifyCommand?: string | null;
    groupId?: string | null;
  }): FleetRun {
    const suffix = randomBytes(3).toString('hex');
    const slug = slugify(opts.name, 'run');
    const name = cleanName(opts.name, `run-${suffix}`);
    const repoSlug = slugify(basename(opts.resolved.repoRoot), 'repo');
    const branch = `devinpp/${slug}-${suffix}`;
    const worktreePath = join(this.#worktreesRoot, `${repoSlug}-${slug}-${suffix}`);
    mkdirSync(this.#worktreesRoot, { recursive: true });
    const add = git(opts.resolved.repoRoot, ['worktree', 'add', '-b', branch, worktreePath, opts.resolved.baseSha], 15_000);
    if (add.status !== 0) {
      throw statusError(`git worktree add failed: ${String(add.stderr ?? add.stdout ?? 'unknown error').trim().slice(0, 500)}`, 400);
    }
    return {
      id: `flt_${randomBytes(10).toString('hex')}`,
      groupId: cleanNullable(opts.groupId, 100),
      name,
      repoRoot: opts.resolved.repoRoot,
      baseRef: opts.resolved.baseRef,
      baseSha: opts.resolved.baseSha,
      branch,
      worktreePath,
      modelId: cleanNullable(opts.modelId, 200),
      prompt: opts.prompt,
      verifyCommand: cleanNullable(opts.verifyCommand, 1000),
      turnId: null,
      sessionId: null,
      status: 'running',
      createdAt: new Date().toISOString(),
      finishedAt: null,
      durationMs: null,
      diff: emptyDiff(),
      verify: null,
      lastSnippet: null,
      error: null,
    };
  }

  #rollbackPreparedRun(run: FleetRun) {
    git(run.repoRoot, ['worktree', 'remove', '--force', run.worktreePath], 15_000);
    git(run.repoRoot, ['worktree', 'prune'], 10_000);
    if (run.branch.startsWith('devinpp/')) git(run.repoRoot, ['branch', '-D', run.branch], 10_000);
  }

  async #spawnPrepared(opts: {
    resolved: { repoRoot: string; baseRef: string; baseSha: string };
    name?: string | null;
    modelId?: string | null;
    prompt: string;
    verifyCommand?: string | null;
    groupId?: string | null;
    wait?: boolean;
  }): Promise<FleetRun> {
    const run = this.#prepareRun(opts);
    this.#persist(run);
    const completion = this.#execute(run, this.#turnExecutor);
    if (opts.wait === true) await completion;
    return copyRun(run);
  }

  async spawn(opts: {
    repoPath: string;
    name?: string | null;
    baseRef?: string | null;
    modelId?: string | null;
    prompt: string;
    verifyCommand?: string | null;
    groupId?: string | null;
    wait?: boolean;
  }): Promise<FleetRun> {
    const prompt = String(opts.prompt ?? '').trim();
    if (!prompt) throw statusError('prompt must not be empty', 400);
    if (prompt.length > 16_000) throw statusError('prompt too long (max 16000 characters)', 400);
    const resolved = resolveGitRepoRoot(opts.repoPath, opts.baseRef);
    return this.#spawnPrepared({ ...opts, prompt, resolved });
  }

  async spawnArena(opts: {
    repoPath: string;
    name?: string | null;
    baseRef?: string | null;
    models: string[];
    prompt: string;
    verifyCommand?: string | null;
    wait?: boolean;
  }): Promise<{ groupId: string; runs: FleetRun[] }> {
    const models = [...new Set((opts.models ?? []).map((model) => String(model).trim()).filter(Boolean))];
    if (models.length < 2 || models.length > 4) throw statusError('arena requires between 2 and 4 distinct models', 400);
    const prompt = String(opts.prompt ?? '').trim();
    if (!prompt) throw statusError('prompt must not be empty', 400);
    if (prompt.length > 16_000) throw statusError('prompt too long (max 16000 characters)', 400);
    const resolved = resolveGitRepoRoot(opts.repoPath, opts.baseRef);
    const groupId = `arena_${randomBytes(6).toString('hex')}`;
    const baseName = cleanName(opts.name, 'arena');
    const prepared: FleetRun[] = [];
    try {
      for (const model of models) {
        prepared.push(this.#prepareRun({
          resolved,
          name: `${baseName}-${slugify(model, 'model', 18)}`,
          modelId: model,
          prompt,
          verifyCommand: opts.verifyCommand,
          groupId,
        }));
      }
    } catch (error) {
      for (const run of prepared) this.#rollbackPreparedRun(run);
      throw error;
    }
    const completions = prepared.map((run) => {
      this.#persist(run);
      return this.#execute(run, this.#turnExecutor);
    });
    if (opts.wait === true) await Promise.all(completions);
    return { groupId, runs: prepared.map(copyRun) };
  }

  list(opts: { includeRemoved?: boolean; groupId?: string; limit?: number } = {}): FleetRun[] {
    const merged = new Map<string, FleetRun>();
    for (const run of readRuns(this.#dir)) merged.set(run.id, copyRun(run));
    for (const [id, run] of this.#runs) merged.set(id, copyRun(run));
    return [...merged.values()]
      .filter((run) => opts.includeRemoved === true || run.status !== 'removed')
      .filter((run) => !opts.groupId || run.groupId === opts.groupId)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, Math.max(0, Math.min(100, opts.limit ?? 50)));
  }

  get(id: string): FleetRun | null {
    if (!RUN_ID_PATTERN.test(id)) return null;
    const live = this.#runs.get(id);
    if (live) return copyRun(live);
    const stored = readRuns(this.#dir).find((run) => run.id === id);
    return stored ? copyRun(stored) : null;
  }

  refresh(id: string): FleetRun | null {
    const run = this.get(id);
    if (!run) return null;
    if (!existsSync(run.worktreePath)) return run;
    run.diff = inspectWorktreeDiff(run.worktreePath, run.baseSha);
    this.#persist(run);
    return copyRun(run);
  }

  patch(id: string, maxChars = 60_000): string {
    const run = this.get(id);
    if (!run) throw statusError(`unknown fleet run: ${id}`, 404);
    return readWorktreePatch(run.worktreePath, run.baseSha, maxChars);
  }

  verify(id: string, command?: string): FleetRun {
    const run = this.get(id);
    if (!run) throw statusError(`unknown fleet run: ${id}`, 404);
    const verifyCommand = cleanNullable(command, 1000) ?? run.verifyCommand;
    if (!verifyCommand) throw statusError('no verification command configured for fleet run', 400);
    if (!existsSync(run.worktreePath)) throw statusError('fleet worktree no longer exists', 409);
    run.verify = runWorktreeVerify(run.worktreePath, verifyCommand);
    run.diff = inspectWorktreeDiff(run.worktreePath, run.baseSha);
    this.#persist(run);
    return copyRun(run);
  }

  remove(id: string, opts: { force?: boolean; deleteBranch?: boolean } = {}): FleetRun {
    const run = this.get(id);
    if (!run) throw statusError(`unknown fleet run: ${id}`, 404);
    const worktreeExists = existsSync(run.worktreePath);
    if (worktreeExists && opts.force !== true) {
      const dirty = (gitStdout(run.worktreePath, ['status', '--porcelain=v1']) ?? '').split('\n').filter(Boolean).length;
      const countText = gitStdout(run.worktreePath, ['rev-list', '--count', `${run.baseSha}..HEAD`]);
      const commits = countText == null ? 1 : Number(countText);
      if (dirty > 0 || !Number.isFinite(commits) || commits > 0) {
        throw statusError('worktree has uncommitted changes or commits; pass force=true to remove', 409);
      }
    }
    if (worktreeExists) {
      const args = ['-C', run.repoRoot, 'worktree', 'remove'];
      if (opts.force === true) args.push('--force');
      args.push(run.worktreePath);
      const removed = spawnSync('git', args, { timeout: 15_000, encoding: 'utf8' });
      if (removed.status !== 0) {
        git(run.repoRoot, ['worktree', 'prune'], 10_000);
        if (existsSync(run.worktreePath)) {
          throw statusError(`git worktree remove failed: ${String(removed.stderr ?? removed.stdout ?? 'unknown error').trim().slice(0, 500)}`, 400);
        }
      }
    } else {
      git(run.repoRoot, ['worktree', 'prune'], 10_000);
    }
    if (opts.deleteBranch === true && run.branch.startsWith('devinpp/')) {
      spawnSync('git', ['-C', run.repoRoot, 'branch', '-D', run.branch], { timeout: 10_000, encoding: 'utf8' });
    }
    run.status = 'removed';
    this.#persist(run);
    return copyRun(run);
  }
}
