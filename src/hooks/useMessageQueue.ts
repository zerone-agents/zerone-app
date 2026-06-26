'use client';

import { useState, useEffect, useCallback } from 'react';
import {
  enqueueMessage,
  removeMessage,
  clearQueue,
  getQueue,
  subscribeQueue,
} from '@/lib/message-queue';
import type { QueuedMessage } from '@/types';

export function useMessageQueue(sessionId: string | null) {
  const [queue, setQueue] = useState<QueuedMessage[]>(() =>
    sessionId ? getQueue(sessionId) : [],
  );

  useEffect(() => {
    if (!sessionId) {
      setQueue([]);
      return;
    }
    setQueue(getQueue(sessionId));
    return subscribeQueue(sessionId, () => setQueue(getQueue(sessionId)));
  }, [sessionId]);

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
      removeMessage(sessionId, id);
    },
    [sessionId],
  );

  const clearAll = useCallback(() => {
    if (!sessionId) return;
    clearQueue(sessionId);
  }, [sessionId]);

  return { queue, enqueue, cancelMessage, clearAll };
}
