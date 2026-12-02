import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
let cache: { at: number; result: any } | null = null;

function parseVersion(value: string) {
  const match = value.match(/^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
  if (!match) return null;
  return match.slice(1, 4).map(Number) as number[];
}

function compareVersions(a: number[], b: number[]) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

export async function checkForUpdate(repoRoot: string, force = false) {
  if (!force && cache && Date.now() - cache.at < 60 * 60_000) return cache.result;
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  const current = String(pkg.version ?? '0.0.0');
  try {
    const { stdout } = await execFileAsync('git', ['ls-remote', '--tags', 'origin', 'refs/tags/v*'], { cwd: repoRoot, timeout: 8000, maxBuffer: 1024 * 1024 });
    const tags = stdout.split('\n').map((line) => line.match(/refs\/tags\/(v[^\s^{}]+)$/)?.[1]).filter(Boolean) as string[];
    const versions = tags.map((tag) => ({ tag, parsed: parseVersion(tag) })).filter((x) => x.parsed) as { tag: string; parsed: number[] }[];
    versions.sort((a, b) => compareVersions(a.parsed, b.parsed));
    const latest = versions.at(-1)?.tag ?? null;
    const currentParsed = parseVersion(current);
    const latestParsed = latest ? parseVersion(latest) : null;
    const result = {
      checkedAt: new Date().toISOString(),
      current,
      latest,
      updateAvailable: Boolean(currentParsed && latestParsed && compareVersions(latestParsed, currentParsed) > 0),
      status: latest ? 'ok' : 'no-tags',
      source: 'git ls-remote origin refs/tags/v*',
    };
    cache = { at: Date.now(), result };
    return result;
  } catch (e) {
    const result = { checkedAt: new Date().toISOString(), current, latest: null, updateAvailable: false, status: 'error', error: e instanceof Error ? e.message.slice(0, 300) : String(e), source: 'git ls-remote origin refs/tags/v*' };
    cache = { at: Date.now(), result };
    return result;
  }
}
