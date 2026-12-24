'use client';

import { useEffect } from 'react';
import {
  initQueueDrainer,
  registerSendFn,
  tryDrainNow,
  unregisterSendFn,
} from '@/lib/queue-drainer';
import { subscribeQueue } from '@/lib/message-queue';
import type { SendMessageFn as Send } from '@/types';

type SendMessageFn = Send<boolean | Promise<boolean>>;

export function useMessageQueueDrain(
  sessionId: string | null,
  sendMessage: SendMessageFn,
) {
  useEffect(() => {
    if (!sessionId) return;
    registerSendFn(sessionId, sendMessage);
    return () => unregisterSendFn(sessionId);
  }, [sessionId, sendMessage]);

  useEffect(() => {
    if (!sessionId) return;
    initQueueDrainer();
    const unsubscribe = subscribeQueue(sessionId, () => tryDrainNow(sessionId));
    const timer = setTimeout(() => tryDrainNow(sessionId), 100);
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [sessionId]);
}
