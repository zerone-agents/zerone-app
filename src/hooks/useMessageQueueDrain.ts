'use client';

import { useEffect, useRef } from 'react';
import type { FileAttachment } from '@/types';
import { subscribe } from '@/lib/stream-session-manager';
import { dequeueMessage } from '@/lib/message-queue';

type SendMessageFn = (
  content: string,
  files?: FileAttachment[],
  userPromptAppend?: string,
  displayOverride?: string,
  skillName?: string,
) => void;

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

      sendMessageRef.current(
        next.content,
        next.files,
        next.badgeAppend,
        next.blocksJson,
        next.skillName ?? undefined,
      );
    });
  }, [sessionId]);
}
