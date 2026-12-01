import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { normalizeRpcLine, type NormalizedEvent } from './events.ts';

export function appendEvent(path: string, event: NormalizedEvent) {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(event) + '\n');
}

export function readEvents(path: string): NormalizedEvent[] {
  return readFileSync(path, 'utf8').split('\n').map((line) => {
    if (!line.trim()) return null;
    try {
      const obj = JSON.parse(line);
      if (obj.type && obj.data) return obj as NormalizedEvent;
    } catch {}
    return normalizeRpcLine(line);
  }).filter((e): e is NormalizedEvent => Boolean(e));
}

export function replayTranscript(path: string): NormalizedEvent[] {
  return readFileSync(path, 'utf8').split('\n').map((line) => normalizeRpcLine(line.replace(/^<-?\s*/, ''))).filter((e): e is NormalizedEvent => Boolean(e));
}
