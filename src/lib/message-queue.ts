import { randomUUID } from 'node:crypto';

import type { QueuedMessage } from '@/types';

const queues = new Map<string, QueuedMessage[]>();
const listeners = new Map<string, Set<() => void>>();

function notify(sessionId: string): void {
  const set = listeners.get(sessionId);
  if (set) {
    set.forEach((fn) => fn());
  }
}

export function enqueueMessage(
  sessionId: string,
  payload: Omit<QueuedMessage, 'id' | 'sessionId' | 'createdAt'>,
): string {
  const id = `${sessionId}-${Date.now()}-${randomUUID()}`;
  const queue = queues.get(sessionId) ?? [];
  queue.push({ ...payload, id, sessionId, createdAt: Date.now() });
  queues.set(sessionId, queue);
  notify(sessionId);
  return id;
}

export function dequeueMessage(sessionId: string): QueuedMessage | null {
  const queue = queues.get(sessionId);
  if (!queue || queue.length === 0) return null;
  const next = queue.shift()!;
  if (queue.length === 0) queues.delete(sessionId);
  notify(sessionId);
  return next;
}

export function peekMessage(sessionId: string): QueuedMessage | null {
  const queue = queues.get(sessionId);
  if (!queue || queue.length === 0) return null;
  return queue[0];
}

export function removeMessage(sessionId: string, id: string): void {
  const queue = queues.get(sessionId);
  if (!queue) return;
  const idx = queue.findIndex((m) => m.id === id);
  if (idx === -1) return;
  queue.splice(idx, 1);
  if (queue.length === 0) queues.delete(sessionId);
  notify(sessionId);
}

export function clearQueue(sessionId: string): void {
  if (queues.has(sessionId)) {
    queues.delete(sessionId);
    notify(sessionId);
  }
}

export function getQueue(sessionId: string): QueuedMessage[] {
  return queues.get(sessionId)?.slice() ?? [];
}

export function subscribeQueue(
  sessionId: string,
  listener: () => void,
): () => void {
  let set = listeners.get(sessionId);
  if (!set) {
    set = new Set();
    listeners.set(sessionId, set);
  }
  set.add(listener);
  return () => {
    set!.delete(listener);
    if (set!.size === 0) listeners.delete(sessionId);
  };
}
