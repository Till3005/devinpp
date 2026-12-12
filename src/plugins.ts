import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

export interface PluginCatalogEntry {
  id: string;
  source: string;
  kind: 'agent-workflow' | 'desktop-localization';
  summary: string;
  risk: string;
  costNote: string;
  repoUrl: string;
  starUrl: string;
  issueUrl: string;
}

export const pluginCatalog: PluginCatalogEntry[] = [
  {
    id: 'devin-pstack',
    source: 'Till3005/devin-pstack',
    kind: 'agent-workflow',
    summary: '工程工作流技能包：/poteto-mode、评审、并行 worker 等。',
    risk: '包含高 fanout 工作流； swarm/arena 前请先开启 cost-guard enforce。',
    costNote: '调用并行/循环技能时会放大模型消耗。',
    repoUrl: 'https://github.com/Till3005/devin-pstack',
    starUrl: 'https://github.com/Till3005/devin-pstack/stargazers',
    issueUrl: 'https://github.com/Till3005/devin-pstack/issues/new',
  },
  {
    id: 'devin-desktop-zh',
    source: 'Till3005/devin-desktop-zh',
    kind: 'desktop-localization',
    summary: 'Devin Desktop 中文语言包：菜单、设置、会话面板和登录态界面中文化。',
    risk: '安装后还需运行其官方 setup/patch；会修改本机 Devin.app，但有备份、可 restore。',
    costNote: '不增加模型消耗；OTA 升级后需要重跑一次安装。',
    repoUrl: 'https://github.com/Till3005/devin-desktop-zh',
    starUrl: 'https://github.com/Till3005/devin-desktop-zh/stargazers',
    issueUrl: 'https://github.com/Till3005/devin-desktop-zh/issues/new',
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

export function parseInstalledPluginIds(stdout: string): Set<string> {
  const ids = new Set<string>();
  for (const rawLine of stdout.split('\n')) {
    const bullet = rawLine.match(/^\s*•\s+(\S+)/);
    if (bullet) {
      ids.add(bullet[1]);
      continue;
    }
    const trimmed = rawLine.trim();
    if (!trimmed || /^Plugins\b/i.test(trimmed) || /^[-\s]+$/.test(trimmed)) continue;
    if (/^(?:No plugins|None)\b/i.test(trimmed)) continue;
    if (!/^\s+/.test(rawLine)) continue;
    ids.add(trimmed.split(/\s+/)[0]);
  }
  return ids;
}

export function installedPluginIds() {
  const res = runDevinPlugins(['list']);
  if (res.status !== 0) throw new Error(`devin plugins list failed: ${res.stderr.trim() || res.stdout.trim()}`);
  return parseInstalledPluginIds(res.stdout);
}
