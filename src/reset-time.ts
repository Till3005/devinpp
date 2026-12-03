export function parseResetAtFromText(text: string, nowMs = Date.now()): string | undefined {
  const normalized = String(text ?? '').replace(/\s+/g, ' ');
  const utc = normalized.match(/\b(?:at|until)\s+(\d{1,2}):(\d{2})(?:\s*(am|pm))?\s*UTC\b/i);
  if (utc) {
    let hour = Number(utc[1]);
    const minute = Number(utc[2]);
    const meridiem = String(utc[3] ?? '').toLowerCase();
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
    if (hour >= 0 && hour < 24 && minute >= 0 && minute < 60) {
      const now = new Date(nowMs);
      let resetMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, minute, 0, 0);
      if (resetMs < nowMs - 5 * 60_000) resetMs += 24 * 60 * 60_000;
      return new Date(resetMs).toISOString();
    }
  }
  const resetSeconds = normalized.match(/reset_seconds\\?["']?\s*:\s*"?(\d+)/i);
  if (resetSeconds) {
    const seconds = Number(resetSeconds[1]);
    if (Number.isFinite(seconds) && seconds > 0 && seconds <= 24 * 3600) return new Date(nowMs + seconds * 1000).toISOString();
  }
  let relative = normalized.match(/(?:in|after|within)\s+(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?)\b/i);
  if (!relative) relative = normalized.match(/(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?)\s+(?:until|before)\s+(?:reset|retry|recovery|availability)/i);
  if (!relative) relative = normalized.match(/(\d+)\s*(秒|分钟|小时)\s*后(?:重置|恢复|重试|可用|续跑)?/);
  if (!relative) relative = normalized.match(/(?:还有|剩余)\s*(\d+)\s*(秒|分钟|小时)/);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = String(relative[2] ?? '').toLowerCase();
    const ms = /hour|小时/.test(unit) ? amount * 3_600_000 : /minute|min|分钟/.test(unit) ? amount * 60_000 : amount * 1000;
    if (Number.isFinite(ms) && ms > 0 && ms <= 24 * 3_600_000) return new Date(nowMs + ms).toISOString();
  }
  let absolute = normalized.match(/(?:reset at|resets at|retry at|available at|until)\s+(\d{1,2}):(\d{2})\s*(am|pm)?/i);
  if (!absolute) absolute = normalized.match(/(?:重置时间|恢复时间|重试时间|直到|截至)\D{0,10}(\d{1,2})[:：](\d{2})/);
  if (absolute) {
    let hour = Number(absolute[1]);
    const minute = Number(absolute[2]);
    const meridiem = String(absolute[3] ?? '').toLowerCase();
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
    if (hour >= 0 && hour < 24 && minute >= 0 && minute < 60) {
      const date = new Date(nowMs);
      date.setHours(hour, minute, 0, 0);
      if (date.getTime() <= nowMs) date.setDate(date.getDate() + 1);
      return date.toISOString();
    }
  }
  return undefined;
}
