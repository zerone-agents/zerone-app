'use client';

import { useSyncExternalStore, useCallback } from 'react';
import {
  beginQueueEdit,
  clearQueueWithdrawalIntent,
  findQueuedMessage,
  getQueueEdit,
  getQueueWithdrawalIntent,
  enqueueMessage,
  isQueueItemSending,
  releaseQueueEditReservation,
  removeMessage,
  reserveQueueEdit,
  setQueueWithdrawalIntent,
  steerMessage,
  unsteerMessage,
  clearQueue,
  getQueue,
  subscribeQueue,
} from '@/lib/message-queue';
import { cancelQueuedStream, isQueuedStreamActive } from '@/lib/stream-session-manager';
import { notifyQueueItemWithdrawal } from '@/lib/queue-drainer';
import { showToast } from '@/hooks/useToast';
import { useTranslation } from '@/hooks/useTranslation';
import type { QueuedMessage } from '@/types';

const inflightSteers = new Map<string, Promise<void>>();
type WithdrawalOutcome = 'withdrawn' | 'delivered' | 'failed';
interface WithdrawalMessages { delivered: string; failed: string; editRetained: string }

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
  if (outcome === 'delivered') {
    // The server already started this item. Keep any live local stream and
    // its follow-up controls intact; only remove the stale queue entry.
    removeMessage(sessionId, id);
    releaseQueueEditReservation(sessionId, id);
    if (messages?.delivered) showToast({ type: 'info', message: messages.delivered });
    return;
  }

  // Confirmed withdrawn: only now is it safe to tear down the local /chat
  // attempt that was waiting for registration.
  cancelQueuedStream(sessionId, id);
  if (intent === 'edit') {
    const edited = beginQueueEdit(sessionId, id);
    if (!edited) {
      // Never drop the item if a draft cannot be opened; its text and
      // attachments stay recoverable in the queue. Keep the edit intent
      // blocking automatic dispatch so it is not silently executed instead.
      if (findQueuedMessage(sessionId, id)) {
        setQueueWithdrawalIntent(sessionId, id, 'edit');
        if (messages?.editRetained) showToast({ type: 'warning', message: messages.editRetained });
      } else {
        releaseQueueEditReservation(sessionId, id);
      }
    }
  } else {
    releaseQueueEditReservation(sessionId, id);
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
      const headerState = response.headers.get('x-steer-item-state');
      if (headerState) {
        if (headerState === 'delivered') return 'delivered';
        if (headerState === 'withdrawn') return 'withdrawn';
        return 'failed';
      }
      let text = '';
      try { text = await response.text(); } catch { return 'failed'; }
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { return 'failed'; }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'failed';
      const record = parsed as {
        pending?: unknown; itemState?: unknown; alreadyDelivered?: unknown;
        delivered?: unknown; withdrawn?: unknown; error?: unknown;
      };
      if (typeof record.error === 'string' || record.pending === true) return 'failed';
      if (record.itemState === 'delivered'
        || record.alreadyDelivered === true || record.delivered === true) {
        return 'delivered';
      }
      if (record.itemState === 'withdrawn' || record.withdrawn === true) return 'withdrawn';
      // Legacy cancel responses only carried pending:false. Only accept that
      // exact single-field JSON shape; contradictory fields (for example
      // withdrawn:false or itemState:'pending') remain retryable.
      if (record.pending === false && Object.keys(record).length === 1) return 'withdrawn';
      return 'failed';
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
    editRetained: t('chat.queue.editRetained'),
  }), [t]);

  const startWithdrawal = useCallback((id: string, intent: 'cancel' | 'edit', payload: WithdrawalMessages) => {
    if (!sessionId) return;
    setQueueWithdrawalIntent(sessionId, id, intent);
    notifyQueueItemWithdrawal(sessionId);
    void submitWithdrawal(sessionId, id, payload);
  }, [sessionId]);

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
    const mayHaveReachedServer = hasUncertainSteer(sessionId, message)
      || isQueuedStreamActive(sessionId, id) || isQueueItemSending(id);
    if (!mayHaveReachedServer) {
      removeMessage(sessionId, id);
      return;
    }
    releaseQueueEditReservation(sessionId, id);
    startWithdrawal(id, 'cancel', messages());
  }, [sessionId, messages, startWithdrawal]);

  const editMessage = useCallback((id: string) => {
    if (!sessionId || !reserveQueueEdit(sessionId, id)) return;
    const message = findQueuedMessage(sessionId, id);
    if (!message) {
      releaseQueueEditReservation(sessionId, id);
      return;
    }
    const mayHaveReachedServer = hasUncertainSteer(sessionId, message)
      || isQueuedStreamActive(sessionId, id) || isQueueItemSending(id);
    if (!mayHaveReachedServer) {
      if (!beginQueueEdit(sessionId, id)) releaseQueueEditReservation(sessionId, id);
      return;
    }
    startWithdrawal(id, 'edit', messages());
  }, [sessionId, messages, startWithdrawal]);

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
