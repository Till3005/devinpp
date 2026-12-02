export function parseResetAtFromText(text: string, nowMs = Date.now()): string | undefined {
  const normalized = String(text ?? '').replace(/\s+/g, ' ');
  const utc = normalized.match(/\bat\s+(\d{1,2}):(\d{2})\s*UTC\b/i);
  if (utc) {
    const hour = Number(utc[1]);
    const minute = Number(utc[2]);
    if (hour >= 0 && hour < 24 && minute >= 0 && minute < 60) {
      const now = new Date(nowMs);
      let resetMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, minute, 0, 0);
      if (resetMs < nowMs - 5 * 60_000) resetMs += 24 * 60 * 60_000;
      return new Date(resetMs).toISOString();
    }
  }
  const relative = normalized.match(/(?:reset|retry)[^0-9]{0,30}(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?)\b/i);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = relative[2].toLowerCase();
    const ms = unit.startsWith('hour') ? amount * 3_600_000 : unit.startsWith('min') ? amount * 60_000 : amount * 1000;
    if (Number.isFinite(ms) && ms > 0) return new Date(nowMs + ms).toISOString();
  }
  return undefined;
}
