import crypto from 'crypto';
import { getDb } from './connection';
import type { TaskItem, TaskStatus } from '@/types';

export function getTasksBySession(sessionId: string): TaskItem[] {
  const db = getDb();
  return db.prepare('SELECT * FROM tasks WHERE session_id = ? ORDER BY sort_order ASC, created_at ASC').all(sessionId) as TaskItem[];
}

export function getTask(id: string): TaskItem | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskItem | undefined;
}

export function createTask(sessionId: string, title: string, description?: string): TaskItem {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];

  db.prepare(
    'INSERT INTO tasks (id, session_id, title, status, description, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(id, sessionId, title, 'pending', description || null, 'user', now, now);

  return getTask(id)!;
}

export function updateTask(id: string, updates: { title?: string; status?: TaskStatus; description?: string }): TaskItem | undefined {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const existing = getTask(id);
  if (!existing || existing.source !== 'user') return undefined;

  const title = updates.title ?? existing.title;
  const status = updates.status ?? existing.status;
  const description = updates.description !== undefined ? updates.description : existing.description;

  db.prepare(
    'UPDATE tasks SET title = ?, status = ?, description = ?, updated_at = ? WHERE id = ?'
  ).run(title, status, description, now, id);

  return getTask(id);
}

export function deleteTask(id: string): boolean {
  const db = getDb();
  const result = db.prepare("DELETE FROM tasks WHERE id = ? AND source = 'user'").run(id);
  return result.changes > 0;
}

const SYNC_DEBOUNCE_MS = 500;

interface PendingSync {
  todos: Array<{ id: string; content: string; status: string }>;
  timer: ReturnType<typeof setTimeout> | null;
}

const pendingTaskSyncs = new Map<string, PendingSync>();

export function expireTerminalSdkTasks(sessionId: string): boolean {
  const pending = pendingTaskSyncs.get(sessionId);
  if (pending?.timer) clearTimeout(pending.timer);
  pendingTaskSyncs.delete(sessionId);
  if (pending) syncSdkTasksNow(sessionId, pending.todos);

  const db = getDb();
  const result = db.prepare(`
    DELETE FROM tasks
    WHERE session_id = ?
      AND source = 'sdk'
      AND EXISTS (
        SELECT 1 FROM tasks
        WHERE session_id = ? AND source = 'sdk'
      )
      AND NOT EXISTS (
        SELECT 1 FROM tasks
        WHERE session_id = ?
          AND source = 'sdk'
          AND status IN ('pending', 'in_progress')
      )
  `).run(sessionId, sessionId, sessionId);

  return result.changes > 0;
}

export function syncSdkTasks(
  sessionId: string,
  todos: Array<{ id: string; content: string; status: string }>
): void {
  const existing = pendingTaskSyncs.get(sessionId);
  if (existing?.timer) {
    clearTimeout(existing.timer);
  } else {
    // leading-edge: first call in a burst writes immediately so the UI can refresh
    syncSdkTasksNow(sessionId, todos);
  }

  const entry: PendingSync = { todos, timer: null };
  entry.timer = setTimeout(() => {
    if (!pendingTaskSyncs.has(sessionId)) return;
    pendingTaskSyncs.delete(sessionId);
    syncSdkTasksNow(sessionId, entry.todos);
  }, SYNC_DEBOUNCE_MS);
  pendingTaskSyncs.set(sessionId, entry);
}

export function flushPendingTaskSyncs(): void {
  for (const [sessionId, entry] of pendingTaskSyncs) {
    if (entry.timer) clearTimeout(entry.timer);
    syncSdkTasksNow(sessionId, entry.todos);
  }
  pendingTaskSyncs.clear();
}

function syncSdkTasksNow(
  sessionId: string,
  todos: Array<{ id: string; content: string; status: string }>
): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];

  const mapStatus = (s: string): TaskStatus => {
    switch (s) {
      case 'completed': return 'completed';
      case 'in_progress': return 'in_progress';
      case 'pending': return 'pending';
      case 'cancelled': return 'cancelled';
      default: return 'pending';
    }
  };

  const txn = db.transaction(() => {
    db.prepare("DELETE FROM tasks WHERE session_id = ? AND source = 'sdk'").run(sessionId);

    const insert = db.prepare(
      'INSERT INTO tasks (id, session_id, title, status, description, source, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    for (let i = 0; i < todos.length; i++) {
      const todo = todos[i];
      const taskId = `sdk-${sessionId}-${todo.id}`;
      insert.run(taskId, sessionId, todo.content, mapStatus(todo.status), null, 'sdk', i, now, now);
    }
  });
  txn();
}
