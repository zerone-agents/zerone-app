'use client';

import { useEffect, useRef } from 'react';
import { subscribe } from '@/lib/stream-session-manager';
import { dequeueMessage, peekMessage } from '@/lib/message-queue';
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
  const sendMessageRef = useRef(sendMessage);

  useEffect(() => {
    sendMessageRef.current = sendMessage;
  });

  useEffect(() => {
    if (!sessionId) return;

    return subscribe(sessionId, (event) => {
      if (event.type !== 'completed') return;
      if (event.snapshot.phase !== 'completed') return;

      const next = peekMessage(sessionId);
      if (!next) return;

      const result = sendMessageRef.current(
        next.content,
        next.files,
        next.badgeAppend,
        next.blocksJson,
        next.skillName ?? undefined,
      );
      if (result instanceof Promise) {
        result
          .then((started) => {
            if (started) dequeueMessage(sessionId);
          })
          .catch((err) => console.error('Failed to drain queued message', err));
      } else if (result) {
        dequeueMessage(sessionId);
      }
    });
  }, [sessionId]);
}
