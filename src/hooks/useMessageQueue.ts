'use client';

import { useSyncExternalStore, useCallback } from 'react';
import {
  beginQueueEdit,
  canBeginQueueEdit,
  clearQueueWithdrawalIntent,
  findQueuedMessage,
  getQueueEdit,
  getQueueWithdrawalIntent,
  enqueueMessage,
  removeMessage,
  setQueueWithdrawalIntent,
  steerMessage,
  unsteerMessage,
  clearQueue,
  getQueue,
  subscribeQueue,
} from '@/lib/message-queue';
import { cancelQueuedStream } from '@/lib/stream-session-manager';
import { notifyQueueItemWithdrawal } from '@/lib/queue-drainer';
import { showToast } from '@/hooks/useToast';
import { useTranslation } from '@/hooks/useTranslation';
import type { QueuedMessage } from '@/types';

const inflightSteers = new Map<string, Promise<void>>();
type WithdrawalOutcome = 'withdrawn' | 'delivered' | 'failed';
interface WithdrawalMessages { delivered: string; failed: string }

const withdrawalRequests = new Map<string, Promise<WithdrawalOutcome>>();
const withdrawalMessages = new Map<string, WithdrawalMessages>();

function hasUncertainSteer(sessionId: string, message: QueuedMessage): boolean {
  const key = `${sessionId}:${message.id}`;
  return message.steerOrder !== undefined
    || message.steerRequested === true
    || inflightSteers.has(key)
    || getQueueWithdrawalIntent(sessionId, message.id) !== undefined;
}

function settleWithdrawal(
  sessionId: string,
  id: string,
  key: string,
  outcome: WithdrawalOutcome,
): void {
  const messages = withdrawalMessages.get(key);
  withdrawalMessages.delete(key);
  if (outcome === 'failed') {
    // Do not remove the item or open an edit draft on an unverified outcome:
    // the server may still hold a pending steer. The retained intent also
    // blocks the drainer until a retry is confirmed, and cancel/edit remain
    // clickable to retry.
    if (messages?.failed) showToast({ type: 'warning', message: messages.failed });
    return;
  }

  const intent = getQueueWithdrawalIntent(sessionId, id) ?? 'cancel';
  clearQueueWithdrawalIntent(sessionId, id);
  cancelQueuedStream(sessionId, id);
  if (outcome === 'delivered') {
    removeMessage(sessionId, id);
    if (messages?.delivered) showToast({ type: 'info', message: messages.delivered });
    return;
  }

  if (intent === 'edit') {
    // If an edit draft appeared while withdrawal was in flight and the edit
    // cannot be applied, remove Q rather than leaving a withdrawn queue head.
    const edited = beginQueueEdit(sessionId, id);
    if (!edited) removeMessage(sessionId, id);
  } else {
    removeMessage(sessionId, id);
  }
}

function submitWithdrawal(
  sessionId: string,
  id: string,
  messages: WithdrawalMessages,
): Promise<WithdrawalOutcome> {
  const key = `${sessionId}:${id}`;
  withdrawalMessages.set(key, messages);
  const existing = withdrawalRequests.get(key);
  if (existing) return existing;

  // Withdrawal is sent immediately (never chained behind an in-flight /steer
  // response). Server serialization + tombstones order cancel before/after
  // original steer acceptance and before /chat delivery by itemId.
  const task = (async (): Promise<WithdrawalOutcome> => {
    try {
      const response = await fetch('/api/chat/steer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, cancel: true, itemId: id }),
        keepalive: true,
      });
      if (!response.ok) return 'failed';
      const result = await response.json().catch(() => ({} as Record<string, unknown>));
      const record = result as { pending?: unknown; itemState?: unknown; alreadyDelivered?: unknown; delivered?: unknown };
      if (record.pending === true) return 'failed';
      if (response.headers.get('x-steer-item-state') === 'delivered'
        || record.itemState === 'delivered' || record.alreadyDelivered === true || record.delivered === true) {
        return 'delivered';
      }
      return 'withdrawn';
    } catch {
      return 'failed';
    }
  })();
  withdrawalRequests.set(key, task);
  void task.then(outcome => {
    if (withdrawalRequests.get(key) !== task) return;
    withdrawalRequests.delete(key);
    settleWithdrawal(sessionId, id, key, outcome);
  });
  return task;
}

export function useMessageQueue(sessionId: string | null) {
  const { t } = useTranslation();
  const subscribe = useCallback((onChange: () => void) => {
    if (!sessionId) return () => {};
    return subscribeQueue(sessionId, onChange);
  }, [sessionId]);
  const queue = useSyncExternalStore(subscribe, () => getQueue(sessionId ?? ''));
  const editing = useSyncExternalStore(subscribe, () => sessionId ? getQueueEdit(sessionId) : undefined);

  const messages = useCallback((): WithdrawalMessages => ({
    delivered: t('chat.queue.withdrawDelivered'),
    failed: t('chat.queue.withdrawFailed'),
  }), [t]);

  const enqueue = useCallback(
    (payload: Omit<QueuedMessage, 'id' | 'sessionId' | 'createdAt'>) => {
      if (!sessionId) return '';
      return enqueueMessage(sessionId, payload);
    },
    [sessionId],
  );

  const cancelMessage = useCallback((id: string) => {
    if (!sessionId) return;
    const message = findQueuedMessage(sessionId, id);
    if (!message) return;
    const cancelledStream = cancelQueuedStream(sessionId, id);
    if (!hasUncertainSteer(sessionId, message) && !cancelledStream) {
      removeMessage(sessionId, id);
      return;
    }
    setQueueWithdrawalIntent(sessionId, id, 'cancel');
    notifyQueueItemWithdrawal(sessionId);
    void submitWithdrawal(sessionId, id, messages());
  }, [sessionId, messages]);

  const editMessage = useCallback((id: string) => {
    if (!sessionId || !canBeginQueueEdit(sessionId, id)) return;
    const message = findQueuedMessage(sessionId, id)!;
    const cancelledStream = cancelQueuedStream(sessionId, id);
    if (!hasUncertainSteer(sessionId, message) && !cancelledStream) {
      beginQueueEdit(sessionId, id);
      return;
    }
    setQueueWithdrawalIntent(sessionId, id, 'edit');
    notifyQueueItemWithdrawal(sessionId);
    void submitWithdrawal(sessionId, id, messages());
  }, [sessionId, messages]);

  const steerQueuedMessage = useCallback(
    async (id: string) => {
      if (!sessionId || getQueueWithdrawalIntent(sessionId, id)) return;
      if (!steerMessage(sessionId, id)) return;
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
