export type NotificationItem = {
  id: string;
  type: 'permission' | 'question' | 'completed';
  sessionId: string;
  sessionTitle: string;
  projectName: string;
  summary: string;
  timestamp: number;
};

let current: NotificationItem | null = null;
let queue: NotificationItem[] = [];

export function enqueueNotification(item: NotificationItem): void {
  if (current?.id === item.id) return;
  if (queue.some(q => q.id === item.id)) return;
  if (current === null) {
    current = item;
  } else {
    queue.push(item);
  }
}

export function dequeueCurrent(): NotificationItem | null {
  if (queue.length === 0) {
    current = null;
    return null;
  }
  const next = queue.shift()!;
  current = next;
  return next;
}

export function removeNotification(id: string): void {
  if (current?.id === id) {
    dequeueCurrent();
    return;
  }
  queue = queue.filter(q => q.id !== id);
}

export function removeNotificationsForSession(sessionId: string): boolean {
  if (!sessionId) return false;
  const prevQueueLength = queue.length;
  queue = queue.filter(q => q.sessionId !== sessionId);
  const removedFromQueue = queue.length !== prevQueueLength;
  const removedCurrent = current?.sessionId === sessionId;
  if (removedCurrent) {
    dequeueCurrent();
  }
  return removedCurrent || removedFromQueue;
}

export function updateCurrent(updater: (item: NotificationItem) => NotificationItem): void {
  if (current) {
    current = updater(current);
  }
}

export function getCurrent(): NotificationItem | null {
  return current;
}

export function getQueueSize(): number {
  return queue.length;
}

export function clearQueue(): void {
  current = null;
  queue = [];
}
