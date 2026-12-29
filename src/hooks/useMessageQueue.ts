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

const inflightSteers = new Map<string, Promise<void>>();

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
      const key = `${sessionId}:${id}`;
      const withdrawNow = () => fetch('/api/chat/steer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, cancel: true, itemId: id }),
        keepalive: true,
      });
      // Cancel/edit must revoke any server-side pending steer, including when
      // the original /steer response was lost (steerRequested), an explicit
      // pending:false already cleared steerOrder, or the request is still in
      // flight (serialize the withdrawal after it settles).
      const inflight = inflightSteers.get(key);
      if (inflight) {
        void inflight.finally(() => { void withdrawNow().catch(() => {}); });
      } else if (message?.steerOrder !== undefined || message?.steerRequested === true) {
        void withdrawNow().catch(() => {});
      }
    },
    [sessionId],
  );

  const cancelMessage = useCallback((id: string) => withdraw(id, removeMessage), [withdraw]);
  const editMessage = useCallback((id: string) => withdraw(id, beginQueueEdit), [withdraw]);

  const steerQueuedMessage = useCallback(
    async (id: string) => {
      if (!sessionId || !steerMessage(sessionId, id)) return;
      const key = `${sessionId}:${id}`;
      const task = (async () => {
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
          // Unknown outcome: the server may already have persisted the pending
          // steer even though the response was lost. Keep the item's steerOrder
          // and itemId so cancel/edit revokes the durable row by itemId.
        }
      })();
      inflightSteers.set(key, task);
      await task;
      if (inflightSteers.get(key) === task) inflightSteers.delete(key);
    },
    [sessionId],
  );

  const clearAll = useCallback(() => {
    if (!sessionId) return;
    clearQueue(sessionId);
  }, [sessionId]);

  return { queue, editing, editMessage, enqueue, cancelMessage, steerQueuedMessage, clearAll };
}
