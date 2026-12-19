import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERVICE_LABEL = 'ai.devinpp.daemon';
export const SERVICE_PORT = 3426;

const defaultRepoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function uid() {
  return String(process.getuid!());
}

function escapeXml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

export function servicePlistPath() {
  return join(homedir(), 'Library', 'LaunchAgents', `${SERVICE_LABEL}.plist`);
}

export function servicePathEnv() {
  const dirs = [
    dirname(process.execPath),
    join(homedir(), '.local', 'bin'),
    '/Applications/Devin.app/Contents/Resources/app/extensions/windsurf/devin/bin',
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ];
  return [...new Set(dirs)].join(':');
}

export function servicePlist(repoRoot: string) {
  const cli = join(repoRoot, 'src', 'cli.ts');
  const log = join(homedir(), 'Library', 'Logs', 'devinpp.log');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${SERVICE_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(process.execPath)}</string>
    <string>${escapeXml(cli)}</string>
    <string>serve</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict>
    <key>Crashed</key><true/>
    <key>SuccessfulExit</key><false/>
  </dict>
  <key>WorkingDirectory</key><string>${escapeXml(repoRoot)}</string>
  <key>StandardOutPath</key><string>${escapeXml(log)}</string>
  <key>StandardErrorPath</key><string>${escapeXml(log)}</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${escapeXml(servicePathEnv())}</string></dict>
</dict>
</plist>
`;
}

export function parseLaunchctlPid(output: string) {
  const match = output.match(/^\s*pid = (\d+)\s*$/m);
  return match ? Number(match[1]) : null;
}

export function parseLsofPortOwners(output: string) {
  const owners: { pid: number; command: string; name?: string }[] = [];
  let current: { pid: number; command: string } | null = null;
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) {
      const value = Number(line.slice(1));
      current = Number.isInteger(value) && value > 0 ? { pid: value, command: '' } : null;
    } else if (line.startsWith('c') && current) {
      current.command = line.slice(1);
    } else if (line.startsWith('n') && current) {
      const name = line.slice(1);
      const host = name.slice(0, name.lastIndexOf(':')).replace(/^\[|\]$/g, '');
      if ((host === '127.0.0.1' || host === '0.0.0.0' || host === '*') && !owners.some((owner) => owner.pid === current?.pid)) {
        owners.push({ ...current, name });
      }
    }
  }
  return owners;
}

function launchctlServiceOutput() {
  try {
    return execFileSync('launchctl', ['print', `gui/${uid()}/${SERVICE_LABEL}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return '';
  }
}

export function portSquatterKind(identity: { service?: unknown; repoRoot?: unknown } | null, repoRoot: string) {
  if (identity?.service === 'devinpp' && identity?.repoRoot === repoRoot) return 'own' as const;
  if (identity) return 'foreign' as const;
  return 'unresponsive' as const;
}

export function portOwners(port = SERVICE_PORT) {
  try {
    return parseLsofPortOwners(execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpcn'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    return [];
  }
}

function sleepSync(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function canonicalPath(path: string) {
  try { return realpathSync(path); } catch { return path; }
}

function daemonRepoRootOnPort(port: number) {
  for (const path of ['/api/identity', '/api/state']) {
    try {
      const body = execFileSync('curl', ['-fsS', '--noproxy', '*', '--max-time', '5', `http://127.0.0.1:${port}${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const repoRoot = JSON.parse(body)?.repoRoot;
      if (typeof repoRoot === 'string' && repoRoot) return repoRoot;
    } catch {
    }
  }
  return null;
}

export function stopUnmanagedDaemonPortOwners(port = SERVICE_PORT) {
  const managedPid = parseLaunchctlPid(launchctlServiceOutput());
  const killed: number[] = [];
  for (const owner of portOwners(port)) {
    if (owner.pid === managedPid) continue;
    const endpointRoot = daemonRepoRootOnPort(port);
    const canonicalEndpointRoot = endpointRoot ? canonicalPath(endpointRoot) : null;
    if (canonicalEndpointRoot !== canonicalPath(defaultRepoRoot)) {
      throw new Error(`port ${port} is owned by ${owner.command || 'a process'} (pid ${owner.pid}), but the HTTP endpoint is not the devinpp daemon for ${defaultRepoRoot}; kill ${owner.pid} or set DEVINPP_PORT`);
    }
    try {
      process.kill(owner.pid, 'SIGTERM');
      killed.push(owner.pid);
    } catch (error) {
      if ((error as { code?: string }).code !== 'ESRCH') throw error;
    }
  }
  for (let attempt = 0; killed.length && attempt < 40; attempt += 1) {
    if (!portOwners(port).some((owner) => killed.includes(owner.pid))) return killed;
    sleepSync(50);
  }
  if (killed.length && portOwners(port).some((owner) => killed.includes(owner.pid))) {
    throw new Error(`port ${port} is still owned by a devinpp daemon that did not stop`);
  }
  return killed;
}

export function installService(repoRoot = defaultRepoRoot) {
  stopUnmanagedDaemonPortOwners();
  const path = servicePlistPath();
  mkdirSync(join(homedir(), 'Library', 'LaunchAgents'), { recursive: true });
  writeFileSync(path, servicePlist(repoRoot));
  try { execFileSync('launchctl', ['bootout', `gui/${uid()}`, path], { stdio: 'ignore' }); } catch {}
  execFileSync('launchctl', ['bootstrap', `gui/${uid()}`, path]);
  execFileSync('launchctl', ['kickstart', '-k', `gui/${uid()}/${SERVICE_LABEL}`]);
  return { label: SERVICE_LABEL, path };
}

export function restartService() {
  stopUnmanagedDaemonPortOwners();
  execFileSync('launchctl', ['kickstart', '-k', `gui/${uid()}/${SERVICE_LABEL}`]);
  return { label: SERVICE_LABEL, path: servicePlistPath() };
}

export function uninstallService() {
  const path = servicePlistPath();
  if (existsSync(path)) {
    try { execFileSync('launchctl', ['bootout', `gui/${uid()}`, path], { stdio: 'ignore' }); } catch {}
    unlinkSync(path);
  }
  return { label: SERVICE_LABEL, path };
}

export function serviceStatus() {
  const path = servicePlistPath();
  const installed = existsSync(path);
  const out = launchctlServiceOutput();
  const loaded = out.length > 0;
  return {
    installed,
    loaded,
    running: loaded && out.includes('state = running'),
    pid: parseLaunchctlPid(out),
    label: SERVICE_LABEL,
    path,
  };
}

export function serviceStatusAsync(): Promise<{ installed: boolean; loaded: boolean; running: boolean; pid?: number | null; label: string; path: string }> {
  const path = servicePlistPath();
  const installed = existsSync(path);
  return new Promise((resolve) => {
    execFile('launchctl', ['print', `gui/${uid()}/${SERVICE_LABEL}`], { encoding: 'utf8', timeout: 4000 }, (error, stdout) => {
      const loaded = !error && typeof stdout === 'string' && stdout.length > 0;
      resolve({
        installed,
        loaded,
        running: loaded && stdout.includes('state = running'),
        pid: loaded ? parseLaunchctlPid(stdout) : null,
        label: SERVICE_LABEL,
        path,
      });
    });
  });
}
