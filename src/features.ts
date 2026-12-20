import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, unlinkSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { devinppConfigPath, devinppDataDir } from './state-paths.ts';
import { isPlainJsonObject, readJsonForUpdate } from './json-store.ts';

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
  autoTakeover: boolean;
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
  pasteFix: false,
  cacheKeepalive: false,
  cloudOfficial: true,
  autoTakeover: false,
};

const configPath = devinppConfigPath();

export function loadFeatures(): Features {
  if (!existsSync(configPath)) return { ...DEFAULT_FEATURES };
  try {
    const raw = JSON.parse(readFileSync(configPath, 'utf8'));
    return { ...DEFAULT_FEATURES, ...raw?.features };
  } catch {
    return { ...DEFAULT_FEATURES };
  }
}

// codex++ mutation-safety pattern, scoped to a single-user companion: every write
// is a read-merge-mutate against the freshest on-disk content, the pre-write bytes
// are backed up (capped), and the write itself is tmp+rename atomic so a crash or
// concurrent writer can neither truncate the config nor silently drop sibling keys.
export function updateDevinppConfig(mutator: (config: Record<string, any>) => Record<string, any>, path: string = configPath): Record<string, any> {
  mkdirSync(dirname(path), { recursive: true });
  const existing = readJsonForUpdate(path, {} as Record<string, any>, isPlainJsonObject);
  let raw = '';
  if (path === configPath) {
    try { raw = readFileSync(path, 'utf8'); } catch {
    }
  }
  const next = mutator(existing);
  if (raw && path === configPath) {
    try {
      const backupDir = join(devinppDataDir(), 'config-backups');
      mkdirSync(backupDir, { recursive: true });
      writeFileSync(join(backupDir, `config-${Date.now()}.json`), raw);
      const files = readdirSync(backupDir).filter((f) => f.startsWith('config-')).sort();
      for (const f of files.slice(0, Math.max(0, files.length - 20))) {
        try { unlinkSync(join(backupDir, f)); } catch {
        }
      }
    } catch {
    }
  }
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  renameSync(tmp, path);
  return next;
}

export function saveFeatures(features: Features) {
  updateDevinppConfig((existing) => ({ ...existing, features }));
}
