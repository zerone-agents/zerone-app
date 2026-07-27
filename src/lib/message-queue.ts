import type { QueuedMessage } from '@/types';

const queues = new Map<string, QueuedMessage[]>();
const listeners = new Map<string, Set<() => void>>();
const snapshotCache = new Map<string, QueuedMessage[]>();
const EMPTY_QUEUE: QueuedMessage[] = [];
let nextSteerOrder = 0;

function notify(sessionId: string): void {
  snapshotCache.delete(sessionId);
  const set = listeners.get(sessionId);
  if (set) {
    set.forEach((fn) => fn());
  }
}

export function enqueueMessage(
  sessionId: string,
  payload: Omit<QueuedMessage, 'id' | 'sessionId' | 'createdAt'>,
): string {
  const id = `${sessionId}-${Date.now()}-${crypto.randomUUID()}`;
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

/**
 * Promote a message to the next steering slot. Repeated selections retain the
 * order in which they were selected, then ordinary FIFO items follow.
 */
export function steerMessage(sessionId: string, id: string): boolean {
  const queue = queues.get(sessionId);
  if (!queue) return false;
  const index = queue.findIndex((message) => message.id === id);
  if (index === -1) return false;

  const message = queue[index];
  if (message.steerOrder !== undefined) return true;

  const steered = queue.filter((item) => item.steerOrder !== undefined);
  const ordinary = queue.filter((item) => item.steerOrder === undefined && item.id !== id);
  queues.set(sessionId, [
    ...steered,
    { ...message, steerOrder: ++nextSteerOrder },
    ...ordinary,
  ]);
  notify(sessionId);
  return true;
}

export function clearQueue(sessionId: string): void {
  if (queues.has(sessionId)) {
    queues.delete(sessionId);
    notify(sessionId);
  }
}

export function getQueue(sessionId: string): QueuedMessage[] {
  const queue = queues.get(sessionId);
  if (!queue || queue.length === 0) return EMPTY_QUEUE;

  const cached = snapshotCache.get(sessionId);
  if (
    cached &&
    cached.length === queue.length &&
    cached.every((message, index) => message === queue[index])
  ) {
    return cached;
  }

  const snapshot = queue.slice();
  snapshotCache.set(sessionId, snapshot);
  return snapshot;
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
