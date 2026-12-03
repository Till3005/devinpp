export interface CloudUsageHistoryEntry {
  at?: string;
  orgId?: unknown;
  quota?: unknown;
  sessions?: unknown;
}

export interface CloudSessionBurn {
  uuid: string;
  title?: string;
  field: string;
  samples: number;
  firstAt: string;
  lastAt: string;
  observedHours: number;
  startAcu: number;
  endAcu: number;
  deltaAcu: number;
  acuPerHour: number;
  decreased: boolean;
}

export interface QuotaBurn {
  samples: number;
  firstAt: string;
  lastAt: string;
  observedHours: number;
  startPercentage: number;
  endPercentage: number;
  deltaPercentage: number;
  percentagePerHour: number;
  decreased: boolean;
  projectedHoursToFull: number | null;
  projectedExhaustionAt: string | null;
  resetAt?: string;
}

export interface CloudUsageAttribution {
  windowHours: number;
  samples: number;
  firstAt?: string;
  lastAt?: string;
  observedHours: number;
  sessions: CloudSessionBurn[];
  totalDeltaAcu: number;
  totalAcuPerHour: number;
  quotaBurn: QuotaBurn | null;
  snapshotAgeMinutes: number | null;
  snapshotStale: boolean;
}

const ACU_FIELDS = ['acuUsedIncludingChildren', 'acuUsed', 'acuSinceReset'] as const;
export const CLOUD_SNAPSHOT_STALE_MS = 35 * 60 * 1000;

function finiteNumber(value: unknown) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function analyzeCloudUsageHistory(entries: CloudUsageHistoryEntry[], nowMs = Date.now(), windowMs = 24 * 3600_000): CloudUsageAttribution {
  const timed = entries
    .map((entry) => ({ entry, atMs: Date.parse(entry.at ?? '') }))
    .filter((item) => Number.isFinite(item.atMs) && item.atMs <= nowMs + 60_000)
    .sort((a, b) => a.atMs - b.atMs);
  const windowStart = nowMs - windowMs;
  const latestOrgId = [...timed].reverse().map(({ entry }) => typeof entry.orgId === 'string' && entry.orgId ? entry.orgId : null).find(Boolean);
  const scoped = latestOrgId
    ? timed.filter(({ entry }) => {
      const orgId = typeof entry.orgId === 'string' && entry.orgId ? entry.orgId : null;
      return !orgId || orgId === latestOrgId;
    })
    : timed;
  const windowEntries = scoped.filter((item) => item.atMs >= windowStart);
  const first = windowEntries[0];
  const last = windowEntries.at(-1);
  const observedHours = first && last ? Math.max(0, (last.atMs - first.atMs) / 3600_000) : 0;
  const byUuid = new Map<string, { title?: string; samples: { atMs: number; at: string; values: Record<string, number> }[] }>();

  for (const { entry, atMs } of windowEntries) {
    if (!Array.isArray(entry.sessions)) continue;
    for (const raw of entry.sessions) {
      if (!raw || typeof raw !== 'object') continue;
      const session = raw as Record<string, unknown>;
      const uuid = typeof session.uuid === 'string' ? session.uuid : '';
      if (!uuid) continue;
      const values: Record<string, number> = {};
      for (const field of ACU_FIELDS) {
        const value = finiteNumber(session[field]);
        if (value != null) values[field] = value;
      }
      if (!Object.keys(values).length) continue;
      const current = byUuid.get(uuid) ?? { title: typeof session.title === 'string' ? session.title : undefined, samples: [] };
      if (!current.title && typeof session.title === 'string') current.title = session.title;
      current.samples.push({ atMs, at: entry.at ?? new Date(atMs).toISOString(), values });
      byUuid.set(uuid, current);
    }
  }

  const sessions: CloudSessionBurn[] = [];
  for (const [uuid, item] of byUuid) {
    const field = ACU_FIELDS.find((name) => item.samples.filter((sample) => sample.values[name] != null).length >= 2);
    if (!field) continue;
    const samples = item.samples.filter((sample) => sample.values[field] != null).sort((a, b) => a.atMs - b.atMs);
    const firstSample = samples[0];
    const lastSample = samples.at(-1);
    if (!firstSample || !lastSample || lastSample.atMs <= firstSample.atMs) continue;
    const startAcu = firstSample.values[field];
    const endAcu = lastSample.values[field];
    const hours = (lastSample.atMs - firstSample.atMs) / 3600_000;
    const deltaAcu = endAcu - startAcu;
    const decreased = samples.some((sample, index) => index > 0 && sample.values[field] < samples[index - 1].values[field]);
    sessions.push({
      uuid,
      title: item.title,
      field,
      samples: samples.length,
      firstAt: firstSample.at,
      lastAt: lastSample.at,
      observedHours: hours,
      startAcu,
      endAcu,
      deltaAcu,
      acuPerHour: deltaAcu / hours,
      decreased,
    });
  }
  sessions.sort((a, b) => b.deltaAcu - a.deltaAcu);
  const positive = sessions.filter((session) => !session.decreased && session.deltaAcu > 0);
  const quotaSamples = windowEntries.map(({ entry, atMs }) => {
    const quota = entry.quota && typeof entry.quota === 'object' ? entry.quota as Record<string, unknown> : null;
    const value = finiteNumber(quota?.weekly_percentage);
    if (value == null) return null;
    return {
      atMs,
      at: entry.at ?? new Date(atMs).toISOString(),
      value,
      resetAt: typeof quota?.weekly_reset_at === 'string' ? quota.weekly_reset_at : undefined,
    };
  }).filter((sample): sample is NonNullable<typeof sample> => sample != null);
  const resetKey = (resetAt?: string) => {
    if (!resetAt) return null;
    const ms = Date.parse(resetAt);
    return Number.isFinite(ms) ? `time:${ms}` : `text:${resetAt}`;
  };
  let currentCycleStart = 0;
  let previousKey = resetKey(quotaSamples[0]?.resetAt);
  for (let index = 1; index < quotaSamples.length; index += 1) {
    const currentKey = resetKey(quotaSamples[index].resetAt);
    if (previousKey && currentKey && previousKey !== currentKey) currentCycleStart = index;
    if (currentKey) previousKey = currentKey;
  }
  const cycleSamples = quotaSamples.slice(currentCycleStart);
  let quotaBurn: QuotaBurn | null = null;
  const firstQuota = cycleSamples[0];
  const lastQuota = cycleSamples.at(-1);
  if (firstQuota && lastQuota && lastQuota.atMs > firstQuota.atMs) {
    const hours = (lastQuota.atMs - firstQuota.atMs) / 3600_000;
    const deltaPercentage = lastQuota.value - firstQuota.value;
    const percentagePerHour = deltaPercentage / hours;
    const decreased = cycleSamples.some((sample, index) => index > 0 && sample.value < cycleSamples[index - 1].value);
    const latestResetAt = [...cycleSamples].reverse().find((sample) => sample.resetAt)?.resetAt;
    const resetAtMs = Date.parse(latestResetAt ?? '');
    const rawProjectedHours = !decreased && percentagePerHour > 0 ? Math.max(0, (100 - lastQuota.value) / percentagePerHour) : null;
    const projectedExhaustionMs = rawProjectedHours == null ? null : lastQuota.atMs + rawProjectedHours * 3600_000;
    const crossesReset = projectedExhaustionMs != null && Number.isFinite(resetAtMs) && projectedExhaustionMs > resetAtMs;
    const projectedHoursToFull = projectedExhaustionMs == null || crossesReset ? null : Math.max(0, (projectedExhaustionMs - nowMs) / 3600_000);
    quotaBurn = {
      samples: cycleSamples.length,
      firstAt: firstQuota.at,
      lastAt: lastQuota.at,
      observedHours: hours,
      startPercentage: firstQuota.value,
      endPercentage: lastQuota.value,
      deltaPercentage,
      percentagePerHour,
      decreased,
      projectedHoursToFull,
      projectedExhaustionAt: projectedExhaustionMs == null || crossesReset ? null : new Date(projectedExhaustionMs).toISOString(),
      resetAt: latestResetAt,
    };
  }
  const lastAtMs = last ? Date.parse(last.entry.at ?? '') : Number.NaN;
  const snapshotAgeMinutes = Number.isFinite(lastAtMs) ? Math.max(0, (nowMs - lastAtMs) / 60_000) : null;
  return {
    windowHours: windowMs / 3600_000,
    samples: windowEntries.length,
    firstAt: first?.entry.at,
    lastAt: last?.entry.at,
    observedHours,
    sessions,
    totalDeltaAcu: positive.reduce((sum, session) => sum + session.deltaAcu, 0),
    totalAcuPerHour: positive.reduce((sum, session) => sum + session.acuPerHour, 0),
    quotaBurn,
    snapshotAgeMinutes,
    snapshotStale: snapshotAgeMinutes == null || snapshotAgeMinutes * 60_000 > CLOUD_SNAPSHOT_STALE_MS,
  };
}
