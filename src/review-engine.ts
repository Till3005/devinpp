import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { devinppDataDir } from './state-paths.ts';
import { join } from 'node:path';
import { assertPromptCompleted, connectAuthed, releaseSessionOwnership } from './actions.ts';
import type { AcpClient } from './acp-client.ts';
import { findModelCatalogEntry, readModelCatalog } from './model-catalog.ts';
import { applyPolicy, loadPolicy } from './policy.ts';

export type ReviewKind = 'review' | 'codemap';

export interface ReviewSeveritySummary {
  critical: number;
  high: number;
  medium: number;
  low: number;
}

export interface ReviewReport {
  id: string;
  kind: ReviewKind;
  status: 'running' | 'completed' | 'failed';
  cwd: string;
  sourceSessionId: string | null;
  baseRef: string | null;
  headSha: string | null;
  diffStat: string | null;
  focus: string | null;
  requestedModelId: string | null;
  appliedModelId: string | null;
  startedAt: string;
  finishedAt: string | null;
  markdown: string;
  severity: ReviewSeveritySummary;
  error: string | null;
}

const REVIEW_ID_PATTERN = /^rev_[a-f0-9]{12,32}$/;
const MARKDOWN_LIMIT = 120_000;

export function reviewsDir() {
  return process.env.DEVINPP_REVIEWS_DIR ?? join(devinppDataDir(), 'reviews');
}

function zeroSeverity(): ReviewSeveritySummary {
  return { critical: 0, high: 0, medium: 0, low: 0 };
}

export function summarizeReviewSeverity(markdown: string): ReviewSeveritySummary {
  const summary = zeroSeverity();
  const patterns: Array<[keyof ReviewSeveritySummary, RegExp]> = [
    ['critical', /\[critical\]|\*\*critical\*\*|\bP0\b/i],
    ['high', /\[high\]|\*\*high\*\*|\bP1\b/i],
    ['medium', /\[medium\]|\*\*medium\*\*|\bP2\b/i],
    ['low', /\[low\]|\*\*low\*\*|\bP3\b/i],
  ];
  for (const line of String(markdown ?? '').split('\n')) {
    for (const [key, pattern] of patterns) {
      if (pattern.test(line)) {
        summary[key] += 1;
        break;
      }
    }
  }
  return summary;
}

function bounded(value: string | null | undefined, max: number) {
  const text = String(value ?? '').trim();
  return text ? text.slice(0, max) : null;
}

export function buildReviewPrompt(opts: { cwd: string; baseRef?: string | null; focus?: string | null; diffStat?: string | null; stagedOnly?: boolean }): string {
  const baseRef = bounded(opts.baseRef, 160);
  const focus = bounded(opts.focus, 800);
  const diffStat = bounded(opts.diffStat, 2400);
  const target = opts.stagedOnly
    ? 'the staged working-tree diff (`git diff --cached`)'
    : baseRef
      ? `the live diff for \`git diff ${baseRef}...HEAD\``
      : 'the live working-tree diff against HEAD';
  return [
    'You are an independent adversarial code-review agent. Do not trust the author, prior summaries, or the requested intent; verify everything against the actual repository state.',
    '',
    `Repository: ${opts.cwd}`,
    `Review target: ${target}.`,
    baseRef ? `Base ref: ${baseRef}` : null,
    focus ? `Requested focus: ${focus}` : null,
    diffStat ? `Current diff stat:\n${diffStat}` : 'No diff stat was captured; inspect the repository directly.',
    '',
    'Inspect the real diff and surrounding code with read-only commands. Check correctness, edge cases, security, regressions, data loss risk, concurrency/lifecycle cleanup, and missing or weakened tests. Do not edit files and do not run destructive commands.',
    '',
    'Report only evidence-backed findings. Every finding must cite exact `file:line` evidence and start on its own line with exactly one severity prefix: `[CRITICAL]`, `[HIGH]`, `[MEDIUM]`, or `[LOW]`. Explain impact and the smallest correct fix. If there are no findings, say `NO FINDINGS` and list the verification evidence you checked.',
  ].filter(Boolean).join('\n');
}

export function buildCodemapPrompt(opts: { cwd: string; focus?: string | null }): string {
  const focus = bounded(opts.focus, 800);
  return [
    'You are an independent codebase-cartography agent. Build a practical codemap from the actual repository, not from assumptions or documentation alone.',
    '',
    `Repository: ${opts.cwd}`,
    focus ? `Requested focus: ${focus}` : null,
    '',
    'Use read-only inspection. Produce a concise map covering: entry points; important data shapes and persistence boundaries; core state ownership; major control flow and call graph; external interfaces; high-churn or high-risk hotspots; and the shortest path a new engineer should follow to understand the system. Cite exact `file:line` evidence for important claims. Do not edit files.',
  ].filter(Boolean).join('\n');
}

export function buildFixPromptFromReview(report: ReviewReport): string {
  const markdown = (report.markdown ?? '').slice(0, 6000);
  return [
    `An independent ${report.kind} pass completed for this repository. Treat it as adversarial evidence, not as automatically correct.`,
    '',
    `Review report: ${report.id}`,
    `Repository: ${report.cwd}`,
    report.baseRef ? `Base ref: ${report.baseRef}` : null,
    report.headSha ? `Reviewed HEAD: ${report.headSha}` : null,
    '',
    'Review output:',
    markdown || '(no review output captured)',
    '',
    'Investigate every `[CRITICAL]`, `[HIGH]`, and `[MEDIUM]` finding against the actual code. Fix every confirmed finding at the root cause, keeping changes minimal and general-purpose. If a finding is a false positive, do not change code for it; instead explain the false positive briefly with exact evidence. Re-run the relevant verification gates before stopping and report the exact commands and results.',
  ].filter(Boolean).join('\n');
}

function reportPath(id: string, dir: string) {
  return join(dir, `${id}.json`);
}

function validStoredReport(value: any): ReviewReport | null {
  if (!value || typeof value !== 'object') return null;
  if (!REVIEW_ID_PATTERN.test(String(value.id ?? ''))) return null;
  if (value.kind !== 'review' && value.kind !== 'codemap') return null;
  if (!['running', 'completed', 'failed'].includes(String(value.status ?? ''))) return null;
  if (typeof value.cwd !== 'string' || !value.cwd) return null;
  return {
    id: String(value.id),
    kind: value.kind,
    status: value.status,
    cwd: value.cwd,
    sourceSessionId: typeof value.sourceSessionId === 'string' ? value.sourceSessionId : null,
    baseRef: typeof value.baseRef === 'string' ? value.baseRef : null,
    headSha: typeof value.headSha === 'string' ? value.headSha : null,
    diffStat: typeof value.diffStat === 'string' ? value.diffStat : null,
    focus: typeof value.focus === 'string' ? value.focus : null,
    requestedModelId: typeof value.requestedModelId === 'string' ? value.requestedModelId : null,
    appliedModelId: typeof value.appliedModelId === 'string' ? value.appliedModelId : null,
    startedAt: typeof value.startedAt === 'string' ? value.startedAt : new Date(0).toISOString(),
    finishedAt: typeof value.finishedAt === 'string' ? value.finishedAt : null,
    markdown: typeof value.markdown === 'string' ? value.markdown : '',
    severity: {
      critical: Number.isFinite(Number(value.severity?.critical)) ? Number(value.severity.critical) : 0,
      high: Number.isFinite(Number(value.severity?.high)) ? Number(value.severity.high) : 0,
      medium: Number.isFinite(Number(value.severity?.medium)) ? Number(value.severity.medium) : 0,
      low: Number.isFinite(Number(value.severity?.low)) ? Number(value.severity.low) : 0,
    },
    error: typeof value.error === 'string' ? value.error : null,
  };
}

function writeReportAtomic(report: ReviewReport, dir: string) {
  mkdirSync(dir, { recursive: true });
  const target = reportPath(report.id, dir);
  const temporary = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(temporary, JSON.stringify(report, null, 2), { mode: 0o600 });
  renameSync(temporary, target);
}

function copyReport(report: ReviewReport): ReviewReport {
  return { ...report, severity: { ...report.severity } };
}

export function readReviewReport(id: string, dir = reviewsDir()): ReviewReport | null {
  if (!REVIEW_ID_PATTERN.test(id)) return null;
  try {
    if (!existsSync(reportPath(id, dir))) return null;
    const parsed = validStoredReport(JSON.parse(readFileSync(reportPath(id, dir), 'utf8')));
    return parsed?.id === id ? parsed : null;
  } catch {
    return null;
  }
}

export function listReviewReports(dir = reviewsDir(), limit = 30): ReviewReport[] {
  const reports: ReviewReport[] = [];
  try {
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      const report = readReviewReport(file.slice(0, -5), dir);
      if (report) reports.push(report);
    }
  } catch {
    return [];
  }
  return reports
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .slice(0, Math.max(0, Math.min(200, limit)));
}

function gitOutput(cwd: string, args: string[]) {
  try {
    const result = spawnSync('git', args, { cwd, timeout: 2000, encoding: 'utf8', maxBuffer: 256 * 1024 });
    return result.status === 0 ? String(result.stdout ?? '').trim() : null;
  } catch {
    return null;
  }
}

function captureGitReviewState(cwd: string, baseRef: string | null, stagedOnly: boolean) {
  const headSha = gitOutput(cwd, ['rev-parse', 'HEAD']);
  if (!headSha) return { headSha: null, diffStat: null };
  const attempts = stagedOnly
    ? [['diff', '--cached', '--stat']]
    : baseRef
      ? [['diff', '--stat', `${baseRef}...HEAD`], ['diff', '--stat', 'HEAD'], ['diff', '--stat']]
      : [['diff', '--stat', 'HEAD'], ['diff', '--stat']];
  let diffStat: string | null = null;
  for (const args of attempts) {
    diffStat = gitOutput(cwd, args);
    if (diffStat != null) break;
  }
  return { headSha, diffStat: diffStat ? diffStat.slice(0, 2400) : null };
}

function messageChunk(params: any) {
  const update = params?.update ?? {};
  if (update.sessionUpdate !== 'agent_message_chunk') return '';
  const content = update.content;
  if (typeof content?.text === 'string') return content.text;
  if (typeof content?.content === 'string') return content.content;
  if (Array.isArray(content)) return content.map((part) => typeof part?.text === 'string' ? part.text : '').join('');
  return '';
}

function modelOptionValues(session: any) {
  const option = (session?.configOptions ?? []).find((item: any) => item?.id === 'model');
  return Array.isArray(option?.options) ? option.options.map((item: any) => String(item?.value ?? item?.id ?? '')).filter(Boolean) : [];
}

export class ReviewEngine {
  #dir: string;
  #bin?: string;
  #connect: typeof connectAuthed;
  #catalogProvider: () => ReturnType<typeof readModelCatalog>;
  #policyProvider: typeof loadPolicy;
  #onChange?: (report: ReviewReport) => void;
  #reports = new Map<string, ReviewReport>();

  constructor(opts: {
    dir?: string;
    bin?: string;
    connect?: typeof connectAuthed;
    catalogProvider?: () => ReturnType<typeof readModelCatalog>;
    policyProvider?: typeof loadPolicy;
    onChange?: (report: ReviewReport) => void;
  } = {}) {
    this.#dir = opts.dir ?? reviewsDir();
    this.#bin = opts.bin;
    this.#connect = opts.connect ?? connectAuthed;
    this.#catalogProvider = opts.catalogProvider ?? (() => readModelCatalog({ bin: opts.bin }));
    this.#policyProvider = opts.policyProvider ?? loadPolicy;
    this.#onChange = opts.onChange;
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

  #emit(report: ReviewReport) {
    this.#onChange?.(copyReport(report));
  }

  #persistAndEmit(report: ReviewReport) {
    writeReportAtomic(report, this.#dir);
    this.#emit(report);
  }

  #finish(report: ReviewReport, status: 'completed' | 'failed', error: unknown = null) {
    report.status = status;
    report.finishedAt = new Date().toISOString();
    if (error != null) report.error = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
    if (status === 'completed') report.severity = summarizeReviewSeverity(report.markdown);
    this.#persistAndEmit(report);
    const finished = [...this.#reports.values()].filter((item) => item.status !== 'running');
    if (finished.length > 60) {
      for (const old of finished.slice(0, finished.length - 60)) this.#reports.delete(old.id);
    }
  }

  async #run(report: ReviewReport, validatedModel: string | null, stagedOnly: boolean) {
    let client: AcpClient | null = null;
    let sessionId: string | null = null;
    try {
      client = await this.#connect({
        bin: this.#bin,
        agentType: report.kind,
        model: validatedModel ?? undefined,
        onEvent: (_method, params) => {
          const chunk = messageChunk(params);
          if (!chunk) return;
          report.markdown = `${report.markdown}${chunk}`.slice(0, MARKDOWN_LIMIT);
        },
      });
      const session = await client.sessionNew(report.cwd, []);
      sessionId = String(session?.sessionId ?? '');
      if (!sessionId) throw new Error('ACP did not return a sessionId');
      let currentSession = session;
      const currentModel = (session?.configOptions ?? []).find((item: any) => item?.id === 'model')?.currentValue;
      if (validatedModel && currentModel !== validatedModel) {
        const values = modelOptionValues(session);
        if (values.length && !values.includes(validatedModel)) throw new Error(`session does not offer model ${validatedModel}`);
        const updated = await client.setConfigOption(sessionId, 'model', validatedModel);
        currentSession = { ...currentSession, configOptions: updated?.configOptions ?? currentSession.configOptions };
      }
      const applied = await applyPolicy(client, sessionId, currentSession, this.#policyProvider(), {
        log: () => {},
        catalogEntries: this.#catalogProvider().entries,
        catalogBin: this.#bin,
      });
      report.appliedModelId = applied.model ?? validatedModel;
      const prompt = report.kind === 'codemap'
        ? buildCodemapPrompt({ cwd: report.cwd, focus: report.focus })
        : buildReviewPrompt({ cwd: report.cwd, baseRef: report.baseRef, focus: report.focus, diffStat: report.diffStat, stagedOnly });
      const result = assertPromptCompleted(await client.prompt(sessionId, prompt), `${report.kind} prompt`);
      if (result.stopReason === 'error') throw new Error('review agent reported an error stop reason');
      this.#finish(report, 'completed');
    } catch (error) {
      this.#finish(report, 'failed', error);
    } finally {
      if (client) await releaseSessionOwnership(client, sessionId);
    }
  }

  async start(opts: {
    cwd: string;
    kind?: ReviewKind;
    baseRef?: string | null;
    focus?: string | null;
    sourceSessionId?: string | null;
    modelId?: string | null;
    stagedOnly?: boolean;
    wait?: boolean;
  }): Promise<ReviewReport> {
    const kind = opts.kind ?? 'review';
    const validatedModel = this.#validateModel(opts.modelId);
    const git = captureGitReviewState(opts.cwd, bounded(opts.baseRef, 160), opts.stagedOnly === true);
    const report: ReviewReport = {
      id: `rev_${randomBytes(10).toString('hex')}`,
      kind,
      status: 'running',
      cwd: opts.cwd,
      sourceSessionId: bounded(opts.sourceSessionId, 200),
      baseRef: bounded(opts.baseRef, 160),
      headSha: git.headSha,
      diffStat: git.diffStat,
      focus: bounded(opts.focus, 800),
      requestedModelId: validatedModel,
      appliedModelId: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      markdown: '',
      severity: zeroSeverity(),
      error: null,
    };
    this.#reports.set(report.id, report);
    this.#persistAndEmit(report);
    const completion = this.#run(report, validatedModel, opts.stagedOnly === true);
    if (opts.wait === true) await completion;
    return copyReport(report);
  }

  list(limit = 30): ReviewReport[] {
    const merged = new Map<string, ReviewReport>();
    for (const report of listReviewReports(this.#dir, 200)) merged.set(report.id, report);
    for (const [id, report] of this.#reports) merged.set(id, copyReport(report));
    return [...merged.values()]
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
      .slice(0, Math.max(0, Math.min(200, limit)));
  }

  get(id: string): ReviewReport | null {
    if (!REVIEW_ID_PATTERN.test(id)) return null;
    const live = this.#reports.get(id);
    if (live) return copyReport(live);
    return readReviewReport(id, this.#dir);
  }
}
