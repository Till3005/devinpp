import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { AcpClient } from './acp-client.ts';

export interface QueueItem {
  id: string;
  sessionId: string;
  text: string;
  state: 'pending' | 'sent' | 'failed';
  createdAt: string;
  sentAt?: string;
  error?: string;
}

export function readQueue(path: string): QueueItem[] {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return []; }
}

export function writeQueue(path: string, items: QueueItem[]) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(items, null, 2) + '\n');
}

export function addQueueItem(path: string, sessionId: string, text: string): QueueItem {
  const items = readQueue(path);
  const item: QueueItem = { id: `q-${Date.now()}-${items.length + 1}`, sessionId, text, state: 'pending', createdAt: new Date().toISOString() };
  items.push(item);
  writeQueue(path, items);
  return item;
}

export function recoveryPrompt(reason: string) {
  return `Continue the previous task from the current workspace state. Before doing anything, inspect what is already complete and do not redo finished work. The previous interruption was: ${reason}. If the task is already complete, report completion instead of repeating it.`;
}

export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}



type ConfigOption = { id?: string; currentValue?: string };
type SessionConfig = { configOptions?: ConfigOption[] };

function localApiKey(): string | null {
  try {
    const text = readFileSync(join(homedir(), '.local/share/devin/credentials.toml'), 'utf8');
    return text.match(/^windsurf_api_key\s*=\s*["']?([^"'\n]+)/m)?.[1] ?? null;
  } catch {
    return null;
  }
}

export async function connectAuthed(opts: { bin?: string; auth?: string; onEvent?: (method: string, params: any) => void; onMessage?: (message: any) => void }) {
  const client = new AcpClient({
    bin: opts.bin,
    onNotification: opts.onEvent,
    onMessage: opts.onMessage,
  }).connect(opts.bin);
  const apiKey = localApiKey();
  try {
    await withTimeout(
      client.initialize({ name: 'devinpp', version: '0.0.1' }, { fs: { readTextFile: false, writeTextFile: false }, terminal: false }),
      10_000,
      'ACP initialize timed out; check the bundled devin binary',
    );
    await withTimeout(
      client.authenticate(opts.auth ?? 'devin-browser', apiKey ? { api_key: apiKey } : undefined),
      10_000,
      'ACP authenticate timed out; run devin auth login first or finish browser login',
    );
    return client;
  } catch (e) {
    client.dispose();
    throw e;
  }
}
