'use client';

import { useEffect } from 'react';
import {
  initQueueDrainer,
  registerSendFn,
  tryDrainNow,
  unregisterSendFn,
} from '@/lib/queue-drainer';
import { subscribeQueue } from '@/lib/message-queue';
import type { FileAttachment } from '@/types';

type SendMessageFn = (
  content: string,
  files?: FileAttachment[],
  userPromptAppend?: string,
  displayOverride?: string,
  skillName?: string,
  skillSourceId?: string,
) => boolean | Promise<boolean>;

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
