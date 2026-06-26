'use client';

import { useEffect, useRef } from 'react';
import { subscribe } from '@/lib/stream-session-manager';
import { dequeueMessage } from '@/lib/message-queue';
import type { FileAttachment } from '@/types';

type SendMessageFn = (
  content: string,
  files?: FileAttachment[],
  userPromptAppend?: string,
  displayOverride?: string,
  skillName?: string,
) => void | Promise<void>;

export function useMessageQueueDrain(
  sessionId: string | null,
  sendMessage: SendMessageFn,
) {
  const sendMessageRef = useRef(sendMessage);

  useEffect(() => {
    sendMessageRef.current = sendMessage;
  });

  useEffect(() => {
    if (!sessionId) return;

    return subscribe(sessionId, (event) => {
      if (event.type !== 'completed') return;
      if (event.snapshot.phase !== 'completed') return;

      const next = dequeueMessage(sessionId);
      if (!next) return;

      const result = sendMessageRef.current(
        next.content,
        next.files,
        next.badgeAppend,
        next.blocksJson,
        next.skillName ?? undefined,
      );
      if (result instanceof Promise) {
        result.catch((err) => console.error('Failed to drain queued message', err));
      }
    });
  }, [sessionId]);
}
