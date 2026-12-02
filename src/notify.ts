import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

function quoted(value: string) {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').slice(0, 220);
}

export function notifyUser(title: string, body: string, subtitle = '') {
  if (process.platform !== 'darwin' || process.env.DEVINPP_NOTIFY === '0') return false;
  try {
    execFileSync('osascript', ['-e', `display notification "${quoted(body)}" with title "${quoted(title)}" subtitle "${quoted(subtitle)}"`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export interface WebhookConfig {
  url?: string;
  kind?: 'generic' | 'slack' | 'wecom' | 'dingtalk' | 'feishu';
}

const configPath = join(homedir(), '.config', 'devinpp', 'config.json');

function readConfig(path = configPath) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return {}; }
}

export function readWebhookConfig(path = configPath): WebhookConfig {
  const raw = readConfig(path).webhook ?? {};
  const kind = ['generic', 'slack', 'wecom', 'dingtalk', 'feishu'].includes(raw.kind) ? raw.kind : 'generic';
  return { url: typeof raw.url === 'string' ? raw.url : undefined, kind };
}

export function saveWebhookConfig(patch: WebhookConfig, path = configPath) {
  const config = readConfig(path);
  const current = readWebhookConfig(path);
  const next = { ...current, ...patch };
  if (!next.url) delete next.url;
  config.webhook = next;
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(config, null, 2));
  renameSync(tmp, path);
  return next;
}

export function redactWebhookUrl(url?: string) {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.pathname && u.pathname !== '/' ? `${u.origin}/…` : u.origin;
  } catch {
    return 'configured';
  }
}

function webhookPayload(kind: WebhookConfig['kind'], title: string, body: string, extra: Record<string, unknown>) {
  const text = `${title}\n${body}`.slice(0, 1800);
  if (kind === 'slack') return { text };
  if (kind === 'wecom' || kind === 'dingtalk') return { msgtype: 'text', text: { content: text } };
  if (kind === 'feishu') return { msg_type: 'text', content: { text } };
  return { title, body, text, ...extra };
}

export async function sendWebhookNotification(title: string, body: string, extra: Record<string, unknown> = {}, path = configPath) {
  const config = readWebhookConfig(path);
  if (!config.url) return { sent: false, reason: 'not-configured' };
  let url: URL;
  try {
    url = new URL(config.url);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('webhook must be http(s)');
  } catch (e) {
    return { sent: false, reason: e instanceof Error ? e.message : String(e) };
  }
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(webhookPayload(config.kind, title, body, extra)),
      signal: AbortSignal.timeout(5000),
    });
    return { sent: response.ok, status: response.status, reason: response.ok ? undefined : await response.text().then((t) => t.slice(0, 200)).catch(() => 'webhook failed') };
  } catch (e) {
    return { sent: false, reason: e instanceof Error ? e.message : String(e) };
  }
}


export function lifecycleNotificationCandidates(queueItems: any[], probe: any, nowMs = Date.now()) {
  const out: { key: string; title: string; body: string; repeatMs: number }[] = [];
  const pending = queueItems.filter((q) => q.state === 'pending');
  if (probe?.state === 'limited' && probe?.freshness !== 'stale' && pending.length) {
    const when = probe.resetAt ?? probe.nextProbeAt ?? '未知时间';
    out.push({
      key: `probe-limited:${when}`,
      title: 'Devin++ 限流等待',
      body: `${pending.length} 个续跑排队；预计 ${when} 后先探测再恢复。`,
      repeatMs: 30 * 60_000,
    });
  }
  for (const item of queueItems) {
    const at = Date.parse(item.sentAt ?? '');
    const recent = Number.isFinite(at) && nowMs - at < 10 * 60_000;
    if (item.state === 'sent' && recent) {
      out.push({
        key: `queue-sent:${item.id}:${item.sentAt}`,
        title: 'Devin++ 已恢复会话',
        body: `${item.sessionId} 恢复回合完成：${item.proof?.stopReason ?? 'unknown'}，output ${item.proof?.outputTokens ?? '?'} tokens。`,
        repeatMs: 24 * 3600_000,
      });
    }
    if (item.state === 'failed') {
      const failedAt = Date.parse(item.failedAt ?? item.sentAt ?? item.createdAt ?? '');
      if (Number.isFinite(failedAt) && nowMs - failedAt < 10 * 60_000) {
        out.push({
          key: `queue-failed:${item.id}:${item.error ?? ''}`,
          title: 'Devin++ 续跑失败',
          body: `${item.sessionId}：${String(item.error ?? 'unknown error').slice(0, 220)}`,
          repeatMs: 24 * 3600_000,
        });
      }
    }
  }
  return out;
}

export function notificationStatePath() {
  return join(homedir(), '.config', 'devinpp', 'notifications.json');
}

function readNotificationState(path = notificationStatePath()): Record<string, string> {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return {}; }
}

function writeNotificationState(state: Record<string, string>, path = notificationStatePath()) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, path);
}

export async function notifyOnce(key: string, title: string, body: string, repeatMs: number, path = notificationStatePath()) {
  const state = readNotificationState(path);
  const last = Date.parse(state[key] ?? '');
  const now = Date.now();
  if (Number.isFinite(last) && now - last < repeatMs) return false;
  const local = notifyUser(title, body);
  const webhook = await sendWebhookNotification(title, body, { key, kind: 'devinpp-notification' });
  if (!local && !webhook.sent) return false;
  state[key] = new Date(now).toISOString();
  writeNotificationState(state, path);
  return true;
}
