'use client';

import { useEffect } from 'react';
import { registerSendFn, initQueueDrainer, tryDrainNow } from '@/lib/queue-drainer';
import type { FileAttachment } from '@/types';

type SendMessageFn = (
  content: string,
  files?: FileAttachment[],
  userPromptAppend?: string,
  displayOverride?: string,
  skillName?: string,
) => boolean | Promise<boolean>;

export function useMessageQueueDrain(
  sessionId: string | null,
  sendMessage: SendMessageFn,
) {
  useEffect(() => {
    if (!sessionId) return;
    registerSendFn(sessionId, sendMessage);
  }, [sessionId, sendMessage]);

  useEffect(() => {
    if (!sessionId) return;
    initQueueDrainer();
    const timer = setTimeout(() => tryDrainNow(sessionId), 100);
    return () => clearTimeout(timer);
  }, [sessionId]);
}
