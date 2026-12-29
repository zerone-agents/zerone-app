import type { EditableDraft, QueuedMessage } from '@/types';

const edits = new Map<string, EditableDraft>();
const editReservations = new Map<string, string>();
const sending = new Set<string>();
const queues = new Map<string, QueuedMessage[]>();
const listeners = new Map<string, Set<() => void>>();
const snapshotCache = new Map<string, QueuedMessage[]>();
export type QueueWithdrawalIntent = 'cancel' | 'edit';
const withdrawalIntents = new Map<string, QueueWithdrawalIntent>();
const EMPTY_QUEUE: QueuedMessage[] = [];

function itemKey(sessionId: string, id: string): string {
  return `${sessionId}:${id}`;
}

export function setQueueWithdrawalIntent(
  sessionId: string,
  id: string,
  intent: QueueWithdrawalIntent,
): void {
  withdrawalIntents.set(itemKey(sessionId, id), intent);
  notify(sessionId);
}

export function getQueueWithdrawalIntent(
  sessionId: string,
  id: string,
): QueueWithdrawalIntent | undefined {
  return withdrawalIntents.get(itemKey(sessionId, id));
}

export function clearQueueWithdrawalIntent(sessionId: string, id: string): void {
  withdrawalIntents.delete(itemKey(sessionId, id));
  notify(sessionId);
}

export function findQueuedMessage(sessionId: string, id: string): QueuedMessage | undefined {
  return queues.get(sessionId)?.find(message => message.id === id);
}

export function canBeginQueueEdit(sessionId: string, id: string): boolean {
  const reserved = editReservations.get(sessionId);
  return !edits.has(sessionId)
    && (!reserved || reserved === id)
    && !sending.has(id)
    && !!findQueuedMessage(sessionId, id);
}

/** Reserve the session's single editing slot before sending a withdrawal. */
export function reserveQueueEdit(sessionId: string, id: string): boolean {
  const reserved = editReservations.get(sessionId);
  if (reserved === id) return true;
  if (reserved || edits.has(sessionId) || sending.has(id) || !findQueuedMessage(sessionId, id)) return false;
  editReservations.set(sessionId, id);
  notify(sessionId);
  return true;
}

export function releaseQueueEditReservation(sessionId: string, id: string): void {
  if (editReservations.get(sessionId) !== id) return;
  editReservations.delete(sessionId);
  notify(sessionId);
}

export function isQueueItemSending(id: string): boolean {
  return sending.has(id);
}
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

// Editing and dispatch compete for the same item. A drain that is still
// waiting for idle will re-read the queue, but a started send cannot be edited.
export function setQueueSending(id: string, active: boolean) {
  if (active) sending.add(id);
  else sending.delete(id);
}

export function getQueueEdit(sessionId: string) {
  return edits.get(sessionId);
}

export function beginQueueEdit(sessionId: string, id: string) {
  const reserved = editReservations.get(sessionId);
  if (edits.has(sessionId) || sending.has(id) || (reserved && reserved !== id)) return;
  const item = queues.get(sessionId)?.find(message => message.id === id);
  if (!item) {
    if (reserved === id) releaseQueueEditReservation(sessionId, id);
    return;
  }
  const draft: EditableDraft = {
    sessionId, content: item.content, files: item.files, skillName: item.skillName,
    consume() {
      if (edits.get(sessionId) !== draft) return;
      edits.delete(sessionId);
      notify(sessionId);
    },
  };
  edits.set(sessionId, draft);
  if (reserved === id) editReservations.delete(sessionId);
  removeMessage(sessionId, id);
  return item;
}

export function removeMessage(sessionId: string, id: string): QueuedMessage | undefined {
  const queue = queues.get(sessionId);
  if (!queue) return;
  const idx = queue.findIndex((m) => m.id === id);
  if (idx === -1) return;
  const [removed] = queue.splice(idx, 1);
  withdrawalIntents.delete(itemKey(sessionId, id));
  if (editReservations.get(sessionId) === id) editReservations.delete(sessionId);
  if (queue.length === 0) queues.delete(sessionId);
  notify(sessionId);
  return removed;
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

/**
 * Return one promoted item to the ordinary retryable FIFO tail/order after the
 * runtime refused to accept its steer request. Never pretend an unpersisted
 * steer is still armed.
 */
export function unsteerMessage(sessionId: string, id: string): boolean {
  const queue = queues.get(sessionId);
  if (!queue) return false;
  const index = queue.findIndex((message) => message.id === id);
  if (index === -1 || queue[index].steerOrder === undefined) return false;
  const updated = queue.map((message) => (
    message.id === id ? { ...message, steerOrder: undefined, steerRequested: true } : message
  ));
  const steered = updated.filter((message) => message.steerOrder !== undefined)
    .sort((a, b) => (a.steerOrder ?? 0) - (b.steerOrder ?? 0));
  const ordinary = updated.filter((message) => message.steerOrder === undefined)
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  queues.set(sessionId, [...steered, ...ordinary]);
  notify(sessionId);
  return true;
}

export function clearQueue(sessionId: string): void {
  const hadEdit = edits.delete(sessionId);
  const hadReservation = editReservations.delete(sessionId);
  for (const key of withdrawalIntents.keys()) {
    if (key.startsWith(`${sessionId}:`)) withdrawalIntents.delete(key);
  }
  if (hadEdit || hadReservation || queues.has(sessionId)) {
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
