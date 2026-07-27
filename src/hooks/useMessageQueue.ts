'use client';

import { useSyncExternalStore, useCallback } from 'react';
import {
  enqueueMessage,
  removeMessage,
  steerMessage,
  clearQueue,
  getQueue,
  subscribeQueue,
} from '@/lib/message-queue';
import type { QueuedMessage } from '@/types';

export function useMessageQueue(sessionId: string | null) {
  const queue = useSyncExternalStore(
    useCallback(
      (onChange) => {
        if (!sessionId) return () => {};
        return subscribeQueue(sessionId, onChange);
      },
      [sessionId],
    ),
    useCallback(() => (sessionId ? getQueue(sessionId) : []), [sessionId]),
  );

  const enqueue = useCallback(
    (payload: Omit<QueuedMessage, 'id' | 'sessionId' | 'createdAt'>) => {
      if (!sessionId) return '';
      return enqueueMessage(sessionId, payload);
    },
    [sessionId],
  );

  const cancelMessage = useCallback(
    (id: string) => {
      if (!sessionId) return;
      const wasSteered = getQueue(sessionId).find((message) => message.id === id)?.steerOrder !== undefined;
      removeMessage(sessionId, id);
      if (wasSteered) {
        void fetch('/api/chat/steer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId, cancel: true }),
        });
      }
    },
    [sessionId],
  );

  const steerQueuedMessage = useCallback(
    (id: string) => {
      if (!sessionId || !steerMessage(sessionId, id)) return;
      // Best effort: a missing/inactive runtime simply lets the promoted item
      // drain normally when the current stream completes.
      void fetch('/api/chat/steer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      });
    },
    [sessionId],
  );

  const clearAll = useCallback(() => {
    if (!sessionId) return;
    clearQueue(sessionId);
  }, [sessionId]);

  return { queue, enqueue, cancelMessage, steerQueuedMessage, clearAll };
}
