import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const API_BASE = 'https://app.devin.ai';

type FetchLike = (input: string, init?: Record<string, unknown>) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<any>;
  text: () => Promise<string>;
}>;

function credentialsPath() {
  return join(process.env.HOME ?? homedir(), '.local/share/devin/credentials.toml');
}

function readApiKey(path = credentialsPath()) {
  try {
    const text = readFileSync(path, 'utf8');
    return text.match(/^windsurf_api_key\s*=\s*["']?([^"'\n]+)/m)?.[1] ?? null;
  } catch {
    return null;
  }
}

async function fetchJson(path: string, key: string, fetchImpl: FetchLike) {
  const response = await fetchImpl(`${API_BASE}${path}`, {
    headers: { authorization: `Bearer ${key}`, 'user-agent': 'devinpp/official-cloud' },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`official cloud API ${path} returned ${response.status}`);
  return response.json();
}

function orgIdFrom(payload: any, configuredOrgId?: string) {
  if (configuredOrgId) return configuredOrgId;
  const orgs = Array.isArray(payload) ? payload : [];
  const ids = [...new Set(orgs.map((org) => typeof org?.org_id === 'string' ? org.org_id : '').filter(Boolean))];
  if (ids.length === 1) return ids[0];
  if (!ids.length) throw new Error('official cloud API returned no organizations');
  throw new Error('official cloud API returned multiple organizations; set DEVINPP_CLOUD_ORG');
}

function normalizeAutomation(raw: any) {
  return {
    id: raw?.automation_id,
    name: raw?.name,
    enabled: raw?.enabled,
    kind: raw?.kind ?? null,
    triggerTypes: (Array.isArray(raw?.triggers) ? raw.triggers : []).map((trigger: any) => trigger?.event_type).filter(Boolean),
    maxAcuLimit: raw?.max_acu_limit ?? null,
    invocationLimit: raw?.invocation_limit ?? null,
    invocationLimitWindowSeconds: raw?.invocation_limit_window_seconds ?? null,
    maxConcurrentRuns: raw?.max_concurrent_runs ?? null,
    lastInvocationAt: raw?.last_invocation_at ?? null,
    lastInvocationSuccess: raw?.last_invocation_success ?? null,
    canTurnOff: raw?.can_turn_off === true,
  };
}

export async function fetchOfficialCloudSnapshot(opts: { credentialsPath?: string; orgId?: string; fetchImpl?: FetchLike } = {}) {
  const key = readApiKey(opts.credentialsPath);
  if (!key) throw new Error('Devin credentials are unavailable');
  const fetchImpl = opts.fetchImpl ?? fetch;
  const orgs = await fetchJson('/api/organizations', key, fetchImpl);
  const orgId = orgIdFrom(orgs, opts.orgId ?? process.env.DEVINPP_CLOUD_ORG);
  const [quota, automationPayload] = await Promise.all([
    fetchJson(`/api/${orgId}/billing/quota/usage`, key, fetchImpl),
    fetchJson(`/api/${orgId}/automations`, key, fetchImpl),
  ]);
  return {
    at: new Date().toISOString(),
    source: 'official-api',
    orgId,
    quota,
    sessions: [],
    automations: (Array.isArray(automationPayload) ? automationPayload : []).map(normalizeAutomation),
  };
}
