import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { devinppConfigPath, devinppDataDir } from './state-paths.ts';
import { updateDevinppConfig } from './features.ts';
import { isPlainJsonObject, readJsonForUpdate } from './json-store.ts';
import { renderQrSvg, renderQrTerminal } from './qr.ts';

export type RemoteScope = 'read' | 'steer' | 'create' | 'approve';
export type RemoteBindMode = 'tailscale' | 'lan';
export interface RemoteBridgeConfig { enabled: boolean; bindMode: RemoteBindMode; host: string | null; port: number; }
export interface PairedDevicePublic { id: string; name: string; scopes: RemoteScope[]; createdAt: string; lastSeenAt: string | null; lastIp: string | null; revoked: boolean; }
export interface NetworkCandidate { interfaceName: string; address: string; kind: 'tailscale' | 'lan'; }
export interface PairingOfferPublic { offerId: string; expiresAt: string; scopes: RemoteScope[]; deviceLabel: string; pairUrl: string; qrSvg: string; qrTerminal: string; }

interface PairedDeviceRecord extends PairedDevicePublic { tokenHash: string; }
interface PairingOfferRecord extends PairingOfferPublic { secretHash: string; createdMs: number; ttlMs: number; used: boolean; }

const ALL_SCOPES: RemoteScope[] = ['read', 'steer', 'create', 'approve'];
export const DEFAULT_REMOTE_CONFIG: RemoteBridgeConfig = { enabled: false, bindMode: 'tailscale', host: null, port: 3427 };

function sha256(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function hashEqual(a: string, b: string) {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

function defaultConfigPath() {
  return process.env.DEVINPP_REMOTE_CONFIG_PATH ?? devinppConfigPath();
}

function defaultDevicesPath() {
  return process.env.DEVINPP_PAIRED_DEVICES_PATH ?? join(devinppDataDir(), 'paired-devices.json');
}

function atomicWriteJson(path: string, value: unknown, mode?: number) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  if (mode != null) chmodSync(tmp, mode);
  renameSync(tmp, path);
}

function sanitizeConfig(raw: any): RemoteBridgeConfig {
  return {
    enabled: raw?.enabled === true,
    bindMode: raw?.bindMode === 'lan' ? 'lan' : 'tailscale',
    host: typeof raw?.host === 'string' && raw.host.trim() ? raw.host.trim() : null,
    port: Number.isInteger(Number(raw?.port)) && Number(raw.port) >= 1 && Number(raw.port) <= 65535 ? Number(raw.port) : DEFAULT_REMOTE_CONFIG.port,
  };
}

export function loadRemoteConfig(configPath = defaultConfigPath()): RemoteBridgeConfig {
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
    return sanitizeConfig({ ...DEFAULT_REMOTE_CONFIG, ...(parsed?.remoteBridge ?? {}) });
  } catch {
    return { ...DEFAULT_REMOTE_CONFIG };
  }
}

export function saveRemoteConfig(patch: Partial<RemoteBridgeConfig>, configPath = defaultConfigPath()): RemoteBridgeConfig {
  const next = sanitizeConfig({ ...loadRemoteConfig(configPath), ...patch });
  updateDevinppConfig((existing) => ({ ...existing, remoteBridge: next }), configPath);
  return next;
}

export function classifyPrivateIpv4(address: string): 'tailscale' | 'lan' | null {
  const parts = String(address ?? '').split('.');
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => /^\d+$/.test(part) ? Number(part) : -1);
  if (octets.some((part) => part < 0 || part > 255)) return null;
  const [a, b] = octets;
  if (a === 100 && b >= 64 && b <= 127) return 'tailscale';
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'lan';
  return null;
}

export function isAllowedBindAddress(address: string, mode: RemoteBindMode): boolean {
  const kind = classifyPrivateIpv4(address);
  return mode === 'tailscale' ? kind === 'tailscale' : kind !== null;
}

export function discoverPrivateInterfaces(): NetworkCandidate[] {
  const out: NetworkCandidate[] = [];
  for (const [interfaceName, entries] of Object.entries(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      const kind = classifyPrivateIpv4(entry.address);
      if (kind) out.push({ interfaceName, address: entry.address, kind });
    }
  }
  return out.sort((a, b) => (a.kind === b.kind ? a.interfaceName.localeCompare(b.interfaceName) : a.kind === 'tailscale' ? -1 : 1));
}

export function resolveBindAddress(config: RemoteBridgeConfig, candidates = discoverPrivateInterfaces()): string | null {
  if (config.host) return isAllowedBindAddress(config.host, config.bindMode) ? config.host : null;
  if (config.bindMode === 'tailscale') return candidates.find((candidate) => candidate.kind === 'tailscale')?.address ?? null;
  return candidates.find((candidate) => candidate.kind === 'tailscale')?.address ?? candidates.find((candidate) => candidate.kind === 'lan')?.address ?? null;
}

const PUBLIC_STATIC = new Set(['/', '/manifest.webmanifest', '/sw.js', '/design/devinpp-mark-white.png', '/design/devinpp-app-icon.png']);
const READ_ROUTES = new Set(['/api/remote/me', '/api/health', '/api/state', '/api/usage', '/api/cloud', '/api/cloud-usage', '/api/analytics', '/api/search', '/api/session/transcript', '/api/create-options', '/api/turns', '/api/interactions', '/api/live-hooks', '/api/events', '/api/events/stream', '/api/queue', '/api/bookmarks', '/api/proofs', '/api/ped/status', '/api/reviews', '/api/review', '/api/fleet']);
const STEER_ROUTES = new Set(['/api/steer', '/api/interrupt', '/api/queue', '/api/queue/cancel', '/api/priority', '/api/bookmarks', '/api/chain/add', '/api/review', '/api/review/apply-fixes', '/api/session/rename', '/api/session/unread']);

export function requiredRemoteScope(method: string, pathname: string): RemoteScope | 'public_pair' | 'deny' {
  const verb = method.toUpperCase();
  if (verb === 'GET' && PUBLIC_STATIC.has(pathname)) return 'public_pair';
  if (verb === 'POST' && pathname === '/api/remote/pair/redeem') return 'public_pair';
  if (verb === 'GET' && READ_ROUTES.has(pathname)) return 'read';
  if (verb === 'POST' && STEER_ROUTES.has(pathname)) return 'steer';
  if (verb === 'DELETE' && pathname === '/api/bookmarks') return 'steer';
  if (verb === 'POST' && (pathname === '/api/session/create' || pathname === '/api/session/handoff')) return 'create';
  if (verb === 'POST' && pathname === '/api/interactions/respond') return 'approve';
  return 'deny';
}

function publicDevice(record: PairedDeviceRecord): PairedDevicePublic {
  const { tokenHash: _tokenHash, ...rest } = record;
  return { ...rest, scopes: [...rest.scopes] };
}

function scopesOrDefault(scopes: unknown): RemoteScope[] {
  if (scopes === undefined) return [...ALL_SCOPES];
  if (!Array.isArray(scopes)) throw new Error('remote scopes must be an array');
  const invalid = scopes.filter((scope) => typeof scope !== 'string' || !(ALL_SCOPES as string[]).includes(scope));
  if (invalid.length) throw new Error(`invalid remote scope: ${String(invalid[0])}`);
  const clean = [...new Set(scopes as RemoteScope[])];
  if (!clean.includes('read')) clean.unshift('read');
  return ALL_SCOPES.filter((scope) => clean.includes(scope));
}

export class RemoteBridgeStore {
  #devicesPath: string;
  #configPath: string;
  #nowMs: () => number;
  #devices: PairedDeviceRecord[] = [];
  #offers: PairingOfferRecord[] = [];
  #redeemAttempts = new Map<string, number[]>();
  #authFailures = new Map<string, number[]>();
  #writeWindows = new Map<string, number[]>();
  #lastSeenWrite = new Map<string, number>();

  constructor(opts: { devicesPath?: string; configPath?: string; nowMs?: () => number } = {}) {
    this.#devicesPath = opts.devicesPath ?? defaultDevicesPath();
    this.#configPath = opts.configPath ?? defaultConfigPath();
    this.#nowMs = opts.nowMs ?? (() => Date.now());
    this.#loadDevices();
  }

  get configPath() { return this.#configPath; }

  #loadDevices() {
    const parsed = readJsonForUpdate(this.#devicesPath, null, (v) => isPlainJsonObject(v) || Array.isArray(v)) as any;
    const rows = Array.isArray(parsed) ? parsed : parsed?.devices;
    this.#devices = Array.isArray(rows) ? rows.filter((row) => row && typeof row.id === 'string' && typeof row.tokenHash === 'string') : [];
  }

  #saveDevices() {
    atomicWriteJson(this.#devicesPath, { devices: this.#devices }, 0o600);
  }

  #pruneOffers() {
    const now = this.#nowMs();
    this.#offers = this.#offers.filter((offer) => !offer.used && offer.createdMs + offer.ttlMs > now);
  }

  #window(map: Map<string, number[]>, key: string, limit: number, windowMs: number, countNow: boolean) {
    const now = this.#nowMs();
    const values = (map.get(key) ?? []).filter((at) => now - at < windowMs);
    if (values.length >= limit) {
      map.set(key, values);
      return false;
    }
    if (countNow) values.push(now);
    map.set(key, values);
    return true;
  }

  createPairingOffer(opts: { bindAddress: string; port: number; scopes?: RemoteScope[]; deviceLabel?: string; ttlMs?: number }): PairingOfferPublic {
    const scopes = scopesOrDefault(opts.scopes);
    if (!scopes.length) throw new Error('at least one valid remote scope is required');
    this.#pruneOffers();
    if (this.#offers.length >= 5) throw Object.assign(new Error('too many active pairing offers'), { statusCode: 429 });
    const offerId = `offer_${randomBytes(8).toString('hex')}`;
    const secret = randomBytes(24).toString('base64url');
    const createdMs = this.#nowMs();
    const ttlMs = Math.max(1000, Math.min(15 * 60_000, opts.ttlMs ?? 5 * 60_000));
    const deviceLabel = String(opts.deviceLabel ?? 'Mobile device').trim().slice(0, 120) || 'Mobile device';
    const pairUrl = `http://${opts.bindAddress}:${opts.port}/#pair=${offerId}.${secret}`;
    const offer: PairingOfferRecord = {
      offerId,
      expiresAt: new Date(createdMs + ttlMs).toISOString(),
      scopes,
      deviceLabel,
      pairUrl,
      qrSvg: renderQrSvg(pairUrl),
      qrTerminal: renderQrTerminal(pairUrl),
      secretHash: sha256(secret),
      createdMs,
      ttlMs,
      used: false,
    };
    this.#offers.push(offer);
    const { secretHash: _secretHash, createdMs: _createdMs, ttlMs: _ttl, used: _used, ...pub } = offer;
    return pub;
  }

  latestActiveOffer(): PairingOfferPublic | null {
    this.#pruneOffers();
    const offer = this.#offers.at(-1);
    if (!offer) return null;
    const { secretHash: _secretHash, createdMs: _createdMs, ttlMs: _ttl, used: _used, ...pub } = offer;
    return pub;
  }

  checkRedeemRateLimit(ip: string): boolean {
    return this.#window(this.#redeemAttempts, ip, 10, 60_000, false);
  }

  redeemPairingOffer(opts: { offerId: string; secret: string; deviceName: string; ip?: string }) {
    const ip = opts.ip ?? 'unknown';
    if (!this.#window(this.#redeemAttempts, ip, 10, 60_000, true)) throw Object.assign(new Error('too many pairing attempts'), { statusCode: 429 });
    const offer = this.#offers.find((item) => item.offerId === opts.offerId);
    const now = this.#nowMs();
    if (!offer || offer.used || offer.createdMs + offer.ttlMs <= now) {
      const error = new Error('pairing offer is unknown, expired, or already used');
      (error as any).statusCode = 401;
      throw error;
    }
    if (!hashEqual(offer.secretHash, sha256(String(opts.secret ?? '')))) {
      const error = new Error('pairing secret does not match');
      (error as any).statusCode = 401;
      throw error;
    }
    offer.used = true;
    const token = `dpp_${randomBytes(32).toString('base64url')}`;
    const record: PairedDeviceRecord = {
      id: `dev_${randomBytes(8).toString('hex')}`,
      name: String(opts.deviceName ?? offer.deviceLabel).trim().slice(0, 120) || offer.deviceLabel,
      scopes: [...offer.scopes],
      createdAt: new Date(now).toISOString(),
      lastSeenAt: null,
      lastIp: null,
      revoked: false,
      tokenHash: sha256(token),
    };
    this.#devices.push(record);
    this.#saveDevices();
    return { device: publicDevice(record), token };
  }

  authenticate(token: string | null, ip: string): { ok: true; device: PairedDevicePublic } | { ok: false; status: 401 | 429; error: string } {
    if (!this.#window(this.#authFailures, ip, 12, 60_000, false)) return { ok: false, status: 429, error: 'too many failed authentication attempts' };
    const supplied = typeof token === 'string' && token.startsWith('dpp_') ? sha256(token) : '';
    let found: PairedDeviceRecord | null = null;
    if (supplied) {
      for (const device of this.#devices) {
        if (!device.revoked && hashEqual(device.tokenHash, supplied)) found = device;
      }
    }
    if (!found) {
      this.#window(this.#authFailures, ip, 12, 60_000, true);
      return { ok: false, status: 401, error: 'invalid or revoked device token' };
    }
    const now = this.#nowMs();
    if (now - (this.#lastSeenWrite.get(found.id) ?? 0) >= 60_000) {
      found.lastSeenAt = new Date(now).toISOString();
      found.lastIp = ip;
      this.#lastSeenWrite.set(found.id, now);
      this.#saveDevices();
    }
    return { ok: true, device: publicDevice(found) };
  }

  checkWriteRateLimit(deviceId: string) {
    return this.#window(this.#writeWindows, deviceId, 60, 60_000, true);
  }

  listDevices(): PairedDevicePublic[] {
    return this.#devices.map(publicDevice).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  revokeDevice(id: string): boolean {
    const device = this.#devices.find((item) => item.id === id);
    if (!device || device.revoked) return false;
    device.revoked = true;
    this.#saveDevices();
    return true;
  }

  revokeAll(): number {
    let count = 0;
    for (const device of this.#devices) {
      if (!device.revoked) {
        device.revoked = true;
        count += 1;
      }
    }
    if (count) this.#saveDevices();
    return count;
  }
}
