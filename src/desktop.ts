import { spawn, spawnSync } from 'node:child_process';
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const stateDir = join(homedir(), '.config', 'devinpp');
const stateFile = join(stateDir, 'desktop.json');

export interface DesktopInstance {
  pid: number;
  port: number;
  startedAt: string;
}

const DEVIN_BINARY = '/Applications/Devin.app/Contents/MacOS/Devin';

export function readInstance(): DesktopInstance | null {
  if (!existsSync(stateFile)) return null;
  try {
    const inst = JSON.parse(readFileSync(stateFile, 'utf8')) as DesktopInstance;
    const alive = spawnSync('kill', ['-0', String(inst.pid)], { stdio: 'ignore' }).status === 0;
    return alive ? inst : null;
  } catch {
    return null;
  }
}

export function isCdpUp(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) })
      .then((r) => resolve(r.ok))
      .catch(() => resolve(false));
  });
}

export async function launchDesktop(port = 9222): Promise<DesktopInstance> {
  const existing = readInstance();
  if (existing && await isCdpUp(existing.port)) return existing;
  if (!existsSync(DEVIN_BINARY)) throw new Error(`Devin Desktop not found at ${DEVIN_BINARY}`);
  const child = spawn(DEVIN_BINARY, [`--remote-debugging-port=${port}`], { detached: true, stdio: 'ignore' });
  child.unref();
  const inst: DesktopInstance = { pid: child.pid ?? 0, port, startedAt: new Date().toISOString() };
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(stateFile, JSON.stringify(inst, null, 2));
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    if (await isCdpUp(port)) return inst;
  }
  throw new Error(`Devin Desktop launched (pid ${inst.pid}) but CDP port ${port} did not come up in 30s`);
}
