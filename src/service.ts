import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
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
  <key>KeepAlive</key><true/>
  <key>WorkingDirectory</key><string>${escapeXml(repoRoot)}</string>
  <key>StandardOutPath</key><string>${escapeXml(log)}</string>
  <key>StandardErrorPath</key><string>${escapeXml(log)}</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string></dict>
</dict>
</plist>
`;
}

export function parseLaunchctlPid(output: string) {
  const match = output.match(/^\s*pid = (\d+)\s*$/m);
  return match ? Number(match[1]) : null;
}

export function parseLsofPortOwners(output: string) {
  const owners: { pid: number; command: string }[] = [];
  let pid: number | null = null;
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) {
      const value = Number(line.slice(1));
      pid = Number.isInteger(value) && value > 0 ? value : null;
    } else if (line.startsWith('c') && pid != null) {
      owners.push({ pid, command: line.slice(1) });
      pid = null;
    }
  }
  return owners;
}

export function isDevinppServeCommand(command: string) {
  const parts = command.trim().split(/\s+/);
  return parts.length >= 3
    && /(?:^|\/)node(?:\d+)?$/.test(parts[0])
    && (parts[1] === 'src/cli.ts' || parts[1].endsWith('/src/cli.ts'))
    && parts[2] === 'serve';
}

function launchctlServiceOutput() {
  try {
    return execFileSync('launchctl', ['print', `gui/${uid()}/${SERVICE_LABEL}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return '';
  }
}

function portOwners(port = SERVICE_PORT) {
  try {
    return parseLsofPortOwners(execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    return [];
  }
}

function sleepSync(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function processCommand(pid: number) {
  try {
    return execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

export function stopUnmanagedDaemonPortOwners(port = SERVICE_PORT) {
  const managedPid = parseLaunchctlPid(launchctlServiceOutput());
  const killed: number[] = [];
  for (const owner of portOwners(port)) {
    if (owner.pid === managedPid) continue;
    const command = processCommand(owner.pid);
    if (!command) continue;
    if (!isDevinppServeCommand(command)) {
      throw new Error(`port ${port} is owned by pid ${owner.pid} (${command}), not the devinpp daemon`);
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
  if (!existsSync(path)) return { installed: false, running: false, label: SERVICE_LABEL, path };
  try {
    const out = execFileSync('launchctl', ['print', `gui/${uid()}/${SERVICE_LABEL}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return { installed: true, running: out.includes('state = running'), pid: parseLaunchctlPid(out), label: SERVICE_LABEL, path };
  } catch {
    return { installed: true, running: false, label: SERVICE_LABEL, path };
  }
}
