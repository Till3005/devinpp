import { execFile, spawnSync } from 'node:child_process';
import { devinBinary, parseInstalledPluginIds } from './plugins.ts';

export interface OfficialCapabilities {
  at: string;
  binary: string;
  version: string | null;
  doctor: { ok: boolean | null; pass: number; total: number; raw: string };
  daemon: { running: boolean | null; status: string };
  sandbox: { supported: boolean | null; status: string };
  skills: { count: number; names: string[] };
  plugins: { count: number; names: string[] };
  commands: string[];
}

function run(bin: string, args: string[]) {
  const res = spawnSync(bin, args, { encoding: 'utf8', timeout: 8000 });
  return { status: res.status ?? 1, stdout: res.stdout ?? '', stderr: res.stderr ?? '', error: res.error ? String(res.error) : null };
}

function lines(text: string) {
  return text.split('\n').map((line) => line.trim()).filter(Boolean);
}

export function officialCapabilities(): OfficialCapabilities {
  const binary = devinBinary();
  const version = run(binary, ['version']);
  const doctor = run(binary, ['doctor', '--json']);
  const daemon = run(binary, ['daemon', 'status']);
  const sandbox = run(binary, ['sandbox', 'setup']);
  const skills = run(binary, ['skills', 'list']);
  const plugins = run(binary, ['plugins', 'list']);

  let doctorJson: any = null;
  try { doctorJson = JSON.parse(doctor.stdout); } catch {}
  const checks = Array.isArray(doctorJson?.checks) ? doctorJson.checks : [];
  const skillLines = lines(skills.stdout).filter((line) => line.startsWith('/') || line.startsWith('devin-cli'));
  const pluginNames = [...parseInstalledPluginIds(plugins.stdout)];
  const daemonText = (daemon.stdout + daemon.stderr).trim();
  const sandboxText = (sandbox.stdout + sandbox.stderr).trim();

  return {
    at: new Date().toISOString(),
    binary,
    version: version.status === 0 ? version.stdout.trim() || null : null,
    doctor: {
      ok: typeof doctorJson?.ok === 'boolean' ? doctorJson.ok : null,
      pass: checks.filter((check: any) => check.status === 'pass').length,
      total: checks.length,
      raw: checks.map((check: any) => `${check.status}: ${check.check}`).join('\n'),
    },
    daemon: {
      running: /running/i.test(daemonText) && !/no devin daemon is running/i.test(daemonText) ? true : /no devin daemon is running/i.test(daemonText) ? false : null,
      status: daemonText,
    },
    sandbox: {
      supported: /works out of the box|no sandbox setup is required/i.test(sandboxText) ? true : sandbox.status === 0 ? null : false,
      status: sandboxText,
    },
    skills: {
      count: skillLines.length,
      names: skillLines.slice(0, 12).map((line) => line.split(/\s+/)[0]),
    },
    plugins: {
      count: pluginNames.length,
      names: pluginNames,
    },
    commands: ['doctor --json', 'daemon status', 'sandbox setup', 'skills list', 'plugins list', 'plugins update', 'plugins prune'],
  };
}


function runAsync(bin: string, args: string[]): Promise<{ status: number; stdout: string; stderr: string; error: string | null }> {
  return new Promise((resolve) => {
    execFile(bin, args, { encoding: 'utf8', timeout: 8000 }, (error, stdout, stderr) => {
      resolve({
        status: error ? (typeof (error as any).code === 'number' ? (error as any).code : 1) : 0,
        stdout: typeof stdout === 'string' ? stdout : '',
        stderr: typeof stderr === 'string' ? stderr : '',
        error: error ? String(error) : null,
      });
    });
  });
}

function buildCapabilities(binary: string, results: { version: { status: number; stdout: string; stderr: string }; doctor: { stdout: string }; daemon: { stdout: string; stderr: string }; sandbox: { status: number; stdout: string; stderr: string }; skills: { stdout: string }; plugins: { stdout: string } }): OfficialCapabilities {
  const { version, doctor, daemon, sandbox, skills, plugins } = results;
  let doctorJson: any = null;
  try { doctorJson = JSON.parse(doctor.stdout); } catch {}
  const checks = Array.isArray(doctorJson?.checks) ? doctorJson.checks : [];
  const skillLines = lines(skills.stdout).filter((line) => line.startsWith('/') || line.startsWith('devin-cli'));
  const pluginNames = [...parseInstalledPluginIds(plugins.stdout)];
  const daemonText = (daemon.stdout + daemon.stderr).trim();
  const sandboxText = (sandbox.stdout + sandbox.stderr).trim();
  return {
    at: new Date().toISOString(),
    binary,
    version: version.status === 0 ? version.stdout.trim() || null : null,
    doctor: {
      ok: typeof doctorJson?.ok === 'boolean' ? doctorJson.ok : null,
      pass: checks.filter((check: any) => check.status === 'pass').length,
      total: checks.length,
      raw: checks.map((check: any) => `${check.status}: ${check.check}`).join('\n'),
    },
    daemon: {
      running: /running/i.test(daemonText) && !/no devin daemon is running/i.test(daemonText) ? true : /no devin daemon is running/i.test(daemonText) ? false : null,
      status: daemonText,
    },
    sandbox: {
      supported: /works out of the box|no sandbox setup is required/i.test(sandboxText) ? true : sandbox.status === 0 ? null : false,
      status: sandboxText,
    },
    skills: {
      count: skillLines.length,
      names: skillLines.slice(0, 12).map((line) => line.split(/\s+/)[0]),
    },
    plugins: {
      count: pluginNames.length,
      names: pluginNames,
    },
    commands: ['doctor --json', 'daemon status', 'sandbox setup', 'skills list', 'plugins list', 'plugins update', 'plugins prune'],
  };
}

let asyncCache: { at: number; binary: string; value: OfficialCapabilities } | null = null;
let asyncInflight: Promise<OfficialCapabilities> | null = null;

export function officialCapabilitiesAsync(opts: { maxAgeMs?: number; force?: boolean } = {}): Promise<OfficialCapabilities> {
  const maxAgeMs = opts.maxAgeMs ?? 60_000;
  const binary = devinBinary();
  const cacheValid = asyncCache && asyncCache.binary === binary ? asyncCache : null;
  const now = Date.now();
  if (!opts.force && cacheValid && now - cacheValid.at < maxAgeMs) return Promise.resolve(cacheValid.value);
  if (!opts.force && asyncInflight) {
    if (cacheValid) return Promise.resolve(cacheValid.value);
    return asyncInflight;
  }
  const promise = (async () => {
    const [version, doctor, daemon, sandbox, skills, plugins] = await Promise.all([
      runAsync(binary, ['version']),
      runAsync(binary, ['doctor', '--json']),
      runAsync(binary, ['daemon', 'status']),
      runAsync(binary, ['sandbox', 'setup']),
      runAsync(binary, ['skills', 'list']),
      runAsync(binary, ['plugins', 'list']),
    ]);
    const value = buildCapabilities(binary, { version, doctor, daemon, sandbox, skills, plugins });
    asyncCache = { at: Date.now(), binary, value };
    return value;
  })();
  const tracked = promise.finally(() => {
    if (asyncInflight === tracked) asyncInflight = null;
  });
  asyncInflight = tracked;
  if (!opts.force && cacheValid) {
    tracked.catch(() => {});
    return Promise.resolve(cacheValid.value);
  }
  return tracked;
}
