import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

export interface PluginCatalogEntry {
  id: string;
  source: string;
  kind: 'agent-workflow' | 'desktop-localization';
  summary: string;
  risk: string;
  costNote: string;
}

export const pluginCatalog: PluginCatalogEntry[] = [
  {
    id: 'devin-pstack',
    source: 'Till3005/devin-pstack',
    kind: 'agent-workflow',
    summary: 'pstack engineering workflow skills ported for Devin',
    risk: 'Contains high-fanout workflows; use cost limits before swarm/arena-style skills.',
    costNote: 'Can multiply model usage when fanout skills are invoked.',
  },
  {
    id: 'devin-desktop-zh',
    source: 'Till3005/devin-desktop-zh',
    kind: 'desktop-localization',
    summary: 'Chinese localization pack for Devin Desktop',
    risk: 'Patches the local Devin Desktop app when its setup skill is run; require backup and version match.',
    costNote: 'No model fanout by itself.',
  },
];

export function devinBinary() {
  const candidates = [process.env.DEVIN_BIN, '/Applications/Devin.app/Contents/Resources/app/extensions/windsurf/devin/bin/devin', 'devin'].filter(Boolean) as string[];
  for (const candidate of candidates) {
    if (candidate.includes('/') && existsSync(candidate)) return candidate;
    if (!candidate.includes('/')) {
      const found = spawnSync('sh', ['-lc', 'command -v -- "$1"', 'sh', candidate], { encoding: 'utf8' });
      if (found.status === 0) return found.stdout.trim().split('\n')[0];
    }
  }
  throw new Error('devin binary not found; install Devin Desktop first');
}

export function runDevinPlugins(args: string[]) {
  const res = spawnSync(devinBinary(), ['plugins', ...args], { encoding: 'utf8' });
  if (res.error) throw res.error;
  return { status: res.status ?? 1, stdout: res.stdout, stderr: res.stderr };
}

export function installedPluginIds() {
  const res = runDevinPlugins(['list']);
  if (res.status !== 0) throw new Error(`devin plugins list failed: ${res.stderr.trim() || res.stdout.trim()}`);
  return new Set([...res.stdout.matchAll(/•\s+([^\s]+)/g)].map((m) => m[1]));
}
