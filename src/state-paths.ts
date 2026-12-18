import { homedir } from 'node:os';
import { join } from 'node:path';

export function devinppDataDir(): string {
  return process.env.DEVINPP_DATA_DIR ?? join(homedir(), '.config', 'devinpp');
}

export function devinppConfigPath(): string {
  return process.env.DEVINPP_CONFIG_PATH ?? join(devinppDataDir(), 'config.json');
}
