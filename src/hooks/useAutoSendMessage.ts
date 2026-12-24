import { useEffect, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import type { FileAttachment } from '@/types';

interface UseAutoSendMessageOptions {
  sessionId: string;
  enabled?: boolean;
  initialMessagesLength: number;
  sendMessageRef: React.MutableRefObject<((content: string, files?: FileAttachment[], userPromptAppend?: string, displayOverride?: string, skillName?: string, skillSourceId?: string) => Promise<boolean>) | undefined>;
}

export function useAutoSendMessage({ sessionId, enabled = true, initialMessagesLength, sendMessageRef }: UseAutoSendMessageOptions) {
  const searchParams = useSearchParams();
  const initializedRef = useRef(false);
  const autoSendTriggeredRef = useRef(false);

  useEffect(() => {
    if (initialMessagesLength > 0 && !initializedRef.current) {
      initializedRef.current = true;
    }
  }, [initialMessagesLength]);

  useEffect(() => {
    if (!enabled) return;
    if (autoSendTriggeredRef.current) return;
    if (initialMessagesLength > 0) return;

    const autoSendContent = searchParams.get('content') || undefined;
    const autoSendFiles = searchParams.get('files') || undefined;
    const autoSendUserPromptAppend = searchParams.get('userPromptAppend') || undefined;
    const autoSendDisplayOverride = searchParams.get('displayOverride') || undefined;
    const pendingMsgFlag = searchParams.get('pendingMsg');

    let content: string | undefined;
    let files: FileAttachment[] | undefined;
    let userPromptAppend: string | undefined;
    let displayOverride: string | undefined;
    let skillName: string | undefined;
    let skillSourceId: string | undefined;
    let usedStorage = false;

    if (pendingMsgFlag) {
      const stored = sessionStorage.getItem(`zerone:pending-msg:${sessionId}`);
      if (stored) {
        try {
          const parsed = JSON.parse(stored);
          content = parsed.content;
          files = parsed.files;
          userPromptAppend = parsed.userPromptAppend;
          displayOverride = parsed.displayOverride;
          skillName = parsed.skillName;
          skillSourceId = parsed.skillSourceId;
          usedStorage = true;
        } catch { /* ignore */ }
      }
    }

    if (!usedStorage) {
      content = autoSendContent;
      if (autoSendFiles) {
        try { files = JSON.parse(autoSendFiles); } catch { /* ignore */ }
      }
      userPromptAppend = autoSendUserPromptAppend || undefined;
      displayOverride = autoSendDisplayOverride || undefined;
    }

    if (!content) return;

    // Keep the original input until dispatch. A failed revalidation or route
    // change can cancel this timer without consuming the pending request.
    const timer = setTimeout(() => {
      autoSendTriggeredRef.current = true;

      const url = new URL(window.location.href);
      url.searchParams.delete('content');
      url.searchParams.delete('files');
      url.searchParams.delete('userPromptAppend');
      url.searchParams.delete('displayOverride');
      url.searchParams.delete('pendingMsg');
      window.history.replaceState({}, '', url.toString());
      void sendMessageRef.current?.(content, files, userPromptAppend, displayOverride, skillName, skillSourceId).then(started => {
        if (usedStorage && started) sessionStorage.removeItem(`zerone:pending-msg:${sessionId}`);
      });
    }, 100);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, enabled, initialMessagesLength, searchParams]);
}
