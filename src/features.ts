import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export interface Features {
  hud: boolean;
  rescueQueue: boolean;
  pluginManager: boolean;
  extensionHost: boolean;
  notifications: boolean;
  probeBeforeRescue: boolean;
  officialDaemon: boolean;
  autoWatch: boolean;
  autoResume: boolean;
  autoApproveSafeTools: boolean;
  pasteFix: boolean;
  cacheKeepalive: boolean;
  cloudOfficial: boolean;
}

export const DEFAULT_FEATURES: Features = {
  hud: true,
  rescueQueue: true,
  pluginManager: true,
  extensionHost: true,
  notifications: true,
  probeBeforeRescue: true,
  officialDaemon: false,
  autoWatch: true,
  autoResume: true,
  autoApproveSafeTools: true,
  pasteFix: true,
  cacheKeepalive: false,
  cloudOfficial: true,
};

const configPath = join(homedir(), '.config', 'devinpp', 'config.json');

export function loadFeatures(): Features {
  if (!existsSync(configPath)) return { ...DEFAULT_FEATURES };
  try {
    const raw = JSON.parse(readFileSync(configPath, 'utf8'));
    return { ...DEFAULT_FEATURES, ...raw?.features };
  } catch {
    return { ...DEFAULT_FEATURES };
  }
}

export function saveFeatures(features: Features) {
  mkdirSync(join(homedir(), '.config', 'devinpp'), { recursive: true });
  const existing = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) : {};
  writeFileSync(configPath, JSON.stringify({ ...existing, features }, null, 2));
}
