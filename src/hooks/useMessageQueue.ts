'use client';

import { useSyncExternalStore, useCallback } from 'react';
import {
  beginQueueEdit,
  getQueueEdit,
  enqueueMessage,
  removeMessage,
  steerMessage,
  unsteerMessage,
  clearQueue,
  getQueue,
  subscribeQueue,
} from '@/lib/message-queue';
import type { QueuedMessage } from '@/types';

export function useMessageQueue(sessionId: string | null) {
  const subscribe = useCallback((onChange: () => void) => {
    if (!sessionId) return () => {};
    return subscribeQueue(sessionId, onChange);
  }, [sessionId]);
  const queue = useSyncExternalStore(subscribe, () => getQueue(sessionId ?? ''));
  const editing = useSyncExternalStore(subscribe, () => sessionId ? getQueueEdit(sessionId) : undefined);

  const enqueue = useCallback(
    (payload: Omit<QueuedMessage, 'id' | 'sessionId' | 'createdAt'>) => {
      if (!sessionId) return '';
      return enqueueMessage(sessionId, payload);
    },
    [sessionId],
  );

  const withdraw = useCallback(
    (id: string, take: typeof removeMessage) => {
      if (!sessionId) return;
      const message = take(sessionId, id);
      if (message?.steerOrder !== undefined) {
        void fetch('/api/chat/steer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId, cancel: true, itemId: id }),
        });
      }
    },
    [sessionId],
  );

  const cancelMessage = useCallback((id: string) => withdraw(id, removeMessage), [withdraw]);
  const editMessage = useCallback((id: string) => withdraw(id, beginQueueEdit), [withdraw]);

  const steerQueuedMessage = useCallback(
    async (id: string) => {
      if (!sessionId || !steerMessage(sessionId, id)) return;
      try {
        const response = await fetch('/api/chat/steer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId, itemId: id }),
        });
        if (!response.ok) {
          unsteerMessage(sessionId, id);
          return;
        }
        const result = await response.json().catch(() => ({} as { pending?: unknown }));
        if ((result as { pending?: unknown }).pending === false) {
          unsteerMessage(sessionId, id);
        }
      } catch {
        unsteerMessage(sessionId, id);
      }
    },
    [sessionId],
  );

  const clearAll = useCallback(() => {
    if (!sessionId) return;
    clearQueue(sessionId);
  }, [sessionId]);

  return { queue, editing, editMessage, enqueue, cancelMessage, steerQueuedMessage, clearAll };
}
