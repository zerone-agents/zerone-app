import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import type { EditableDraft, FileAttachment, SendMessageFn } from '@/types';

interface UseAutoSendMessageOptions {
  sessionId: string;
  enabled?: boolean;
  initialMessagesLength: number;
  sendMessageRef: React.MutableRefObject<SendMessageFn | undefined>;
}

interface PendingMessage {
  content: string;
  files?: FileAttachment[];
  userPromptAppend?: string;
  displayOverride?: string;
  skillName?: string;
  skillSourceId?: string;
  editOnly?: boolean;
}

export function useAutoSendMessage({ sessionId, enabled = true, initialMessagesLength, sendMessageRef }: UseAutoSendMessageOptions) {
  const searchParams = useSearchParams();
  const dispatched = useRef<string | null>(null);
  const [draft, setDraft] = useState<EditableDraft>();

  useEffect(() => {
    if (!enabled || dispatched.current === sessionId || initialMessagesLength > 0) return;
    const key = `zerone:pending-msg:${sessionId}`;
    let stored: string | null = null;
    try { stored = sessionStorage.getItem(key); } catch { /* URL-only chat can run without storage. */ }
    let pending: PendingMessage | undefined;
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        if (parsed.editOnly || searchParams.get('pendingMsg')) pending = parsed;
      } catch { /* Ignore malformed storage and try URL input. */ }
    }

    const content = pending?.content ?? searchParams.get('content');
    if (!content) return;
    let files = pending?.files;
    if (!pending && searchParams.get('files')) {
      try { files = JSON.parse(searchParams.get('files')!); } catch { /* Ignore malformed URL input. */ }
    }

    const timer = setTimeout(async () => {
      dispatched.current = sessionId;
      const consume = () => {
        if (pending && sessionStorage.getItem(key) === stored) sessionStorage.removeItem(key);
        setDraft(current => current?.sessionId === sessionId ? undefined : current);
      };
      const recover = () => setDraft({ sessionId, content, files, skillName: pending?.skillName, accept: consume });
      // Once a skill request has been dispatched, a remount must never replay
      // the old selection. Keep the editable payload until acknowledged.
      if (pending?.skillName && !pending.editOnly) {
        const editable = JSON.stringify({ ...pending, editOnly: true });
        try {
          sessionStorage.setItem(key, editable);
          stored = editable;
        } catch {
          // If replay protection cannot be persisted, leave the input editable.
          return recover();
        }
      }
      const url = new URL(window.location.href);
      for (const param of ['content', 'files', 'userPromptAppend', 'displayOverride', 'pendingMsg']) {
        url.searchParams.delete(param);
      }
      window.history.replaceState({}, '', url.toString());
      if (pending?.editOnly || (pending?.skillName && !pending.skillSourceId)) return recover();
      const skill = pending?.skillName && pending.skillSourceId
        ? { skillName: pending.skillName, skillSourceId: pending.skillSourceId } : undefined;
      const started = await sendMessageRef.current?.(
        content, files,
        pending ? pending.userPromptAppend : searchParams.get('userPromptAppend') || undefined,
        pending ? pending.displayOverride : searchParams.get('displayOverride') || undefined,
        skill,
      ).catch(() => false);
      if (started) consume();
      else if (pending) recover();
    }, 100);
    return () => clearTimeout(timer);
  }, [sessionId, enabled, initialMessagesLength, searchParams, sendMessageRef]);

  return draft?.sessionId === sessionId ? draft : undefined;
}
