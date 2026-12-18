import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { devinppDataDir } from './state-paths.ts';

export type TaskStatus = 'todo' | 'in_progress' | 'review' | 'done';
export type TaskPriority = 'high' | 'normal' | 'low';

export interface TaskItem {
  id: string;
  number: number;
  title: string;
  body: string;
  status: TaskStatus;
  priority: TaskPriority;
  cwd?: string;
  sessionId?: string;
  createdAt: string;
  updatedAt: string;
}

function tasksPath(): string {
  return process.env.DEVINPP_TASKS_PATH ?? join(devinppDataDir(), 'task-board.json');
}

function atomicWriteJson(path: string, data: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  renameSync(tmp, path);
}

const STATUSES: TaskStatus[] = ['todo', 'in_progress', 'review', 'done'];
const PRIORITIES: TaskPriority[] = ['high', 'normal', 'low'];

function normalizeTask(raw: any): TaskItem | null {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'string' || typeof raw.number !== 'number' || typeof raw.title !== 'string') return null;
  return {
    id: raw.id,
    number: raw.number,
    title: raw.title,
    body: typeof raw.body === 'string' ? raw.body : '',
    status: STATUSES.includes(raw.status) ? raw.status : 'todo',
    priority: PRIORITIES.includes(raw.priority) ? raw.priority : 'normal',
    ...(typeof raw.cwd === 'string' && raw.cwd ? { cwd: raw.cwd } : {}),
    ...(typeof raw.sessionId === 'string' && raw.sessionId ? { sessionId: raw.sessionId } : {}),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

function readStore(): { nextNumber: number; items: TaskItem[] } {
  const path = tasksPath();
  if (!existsSync(path)) return { nextNumber: 1, items: [] };
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    const items = Array.isArray(parsed?.items) ? parsed.items.map(normalizeTask).filter(Boolean) as TaskItem[] : [];
    const maxNumber = items.reduce((max, t) => Math.max(max, t.number), 0);
    const nextNumber = typeof parsed?.nextNumber === 'number' && parsed.nextNumber > maxNumber ? parsed.nextNumber : maxNumber + 1;
    return { nextNumber, items };
  } catch {
    return { nextNumber: 1, items: [] };
  }
}

function writeStore(store: { nextNumber: number; items: TaskItem[] }) {
  atomicWriteJson(tasksPath(), store);
}

export function listTasks(): TaskItem[] {
  return readStore().items;
}

export function createTask(input: { title: string; body?: string; priority?: TaskPriority; cwd?: string }): TaskItem {
  const title = String(input.title ?? '').trim();
  if (!title || title.length > 200) throw new Error('title must be 1-200 chars');
  const body = String(input.body ?? '').slice(0, 8000);
  const priority = PRIORITIES.includes(input.priority as TaskPriority) ? input.priority as TaskPriority : 'normal';
  const store = readStore();
  const now = new Date().toISOString();
  const number = store.nextNumber;
  const task: TaskItem = {
    id: `T-${number}`,
    number,
    title,
    body,
    status: 'todo',
    priority,
    ...(typeof input.cwd === 'string' && input.cwd.trim() ? { cwd: input.cwd.trim() } : {}),
    createdAt: now,
    updatedAt: now,
  };
  store.nextNumber = number + 1;
  store.items.push(task);
  writeStore(store);
  return task;
}

export function updateTask(id: string, patch: { title?: string; body?: string; status?: TaskStatus; priority?: TaskPriority; cwd?: string | null; sessionId?: string | null }): TaskItem | null {
  const store = readStore();
  const idx = store.items.findIndex((t) => t.id === id);
  if (idx < 0) return null;
  const task = { ...store.items[idx] };
  if (patch.title != null) {
    const title = String(patch.title).trim();
    if (!title || title.length > 200) throw new Error('title must be 1-200 chars');
    task.title = title;
  }
  if (patch.body != null) task.body = String(patch.body).slice(0, 8000);
  if (patch.status != null) {
    if (!STATUSES.includes(patch.status)) throw new Error(`status must be one of ${STATUSES.join('|')}`);
    task.status = patch.status;
  }
  if (patch.priority != null) {
    if (!PRIORITIES.includes(patch.priority)) throw new Error(`priority must be one of ${PRIORITIES.join('|')}`);
    task.priority = patch.priority;
  }
  if (patch.cwd !== undefined) {
    if (patch.cwd === null) delete task.cwd;
    else task.cwd = String(patch.cwd);
  }
  if (patch.sessionId !== undefined) {
    if (patch.sessionId === null) delete task.sessionId;
    else task.sessionId = String(patch.sessionId);
  }
  task.updatedAt = new Date().toISOString();
  store.items[idx] = task;
  writeStore(store);
  return task;
}

export function deleteTask(id: string): boolean {
  const store = readStore();
  const idx = store.items.findIndex((t) => t.id === id);
  if (idx < 0) return false;
  store.items.splice(idx, 1);
  writeStore(store);
  return true;
}

export function formatTaskPrompt(task: TaskItem): string {
  return `[${task.id}] ${task.title}${task.body ? `\n\n${task.body}` : ''}`;
}
