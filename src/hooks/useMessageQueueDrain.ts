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

      // Defer to the next macrotask so the completion handler (subscribed after
      // this drain listener) has synchronously finalized the previous assistant
      // first. Without this, the next stream starts before the previous round's
      // 'completed' event is handled, and the trailing localAssistant ends up
      // hidden by isStreaming.
      setTimeout(() => {
        const stillQueued = peekMessage(sessionId);
        if (!stillQueued) return;
        const result = sendMessageRef.current(
          stillQueued.content,
          stillQueued.files,
          stillQueued.badgeAppend,
          stillQueued.blocksJson,
          stillQueued.skillName ?? undefined,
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
      }, 0);
    });
  }, [sessionId]);
}
