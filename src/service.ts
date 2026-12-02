import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERVICE_LABEL = 'ai.devinpp.daemon';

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

export function installService(repoRoot = defaultRepoRoot) {
  const path = servicePlistPath();
  mkdirSync(join(homedir(), 'Library', 'LaunchAgents'), { recursive: true });
  writeFileSync(path, servicePlist(repoRoot));
  try { execFileSync('launchctl', ['bootout', `gui/${uid()}`, path], { stdio: 'ignore' }); } catch {}
  execFileSync('launchctl', ['bootstrap', `gui/${uid()}`, path]);
  execFileSync('launchctl', ['kickstart', '-k', `gui/${uid()}/${SERVICE_LABEL}`]);
  return { label: SERVICE_LABEL, path };
}

export function restartService() {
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
    return { installed: true, running: out.includes('state = running'), label: SERVICE_LABEL, path };
  } catch {
    return { installed: true, running: false, label: SERVICE_LABEL, path };
  }
}
