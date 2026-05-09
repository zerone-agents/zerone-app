import { useEffect } from 'react';
import type { Message, SessionStreamSnapshot } from '@/types';
import {
  subscribe,
  getSnapshot,
  clearSnapshot,
} from '@/lib/stream-session-manager';
import { transferPendingToMessage } from '@/lib/image-ref-store';
import { useTranslation } from '@/hooks/useTranslation';
import type { TranslationKey } from '@/i18n';

interface UseStreamSubscriptionOpts {
  sessionId: string;
  setStreamSnapshot: React.Dispatch<React.SetStateAction<SessionStreamSnapshot | null>>;
  setStreamingSessionId: (id: string) => void;
  setPendingApprovalSessionId: (id: string) => void;
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
}

function buildErrorContent(
  snapshot: SessionStreamSnapshot,
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
): string | null {
  const { errorCode, errorParams } = snapshot;
  if (!errorCode) return null;
  return t(errorCode as TranslationKey, errorParams ?? undefined);
}

async function persistErrorToDb(
  sessionId: string,
  content: string,
): Promise<Message | null> {
  try {
    const res = await fetch('/api/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: sessionId, role: 'error', content }),
    });
    if (res.ok) {
      const data = await res.json();
      return data.message as Message;
    }
  } catch { /* best effort */ }
  return null;
}

function makeLocalError(sessionId: string, content: string): Message {
  return {
    id: 'error-' + Date.now(),
    session_id: sessionId,
    role: 'error',
    content,
    created_at: new Date().toISOString(),
  };
}

function handleStreamError(
  sessionId: string,
  errorContent: string,
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>,
  signal: AbortSignal,
) {
  persistErrorToDb(sessionId, errorContent).then((saved) => {
    fetch(`/api/chat/sessions/${sessionId}/messages?limit=50`, { signal })
      .then(res => res.ok ? res.json() : null)
      .then(data => {
        if (data?.messages) {
          const hasError = data.messages.some(
            (m: Message) => m.role === 'error' && m.content === errorContent,
          );
          if (hasError) {
            setMessages(data.messages);
          } else {
            setMessages([...data.messages, saved ?? makeLocalError(sessionId, errorContent)]);
          }
        } else {
          setMessages((prev) => [...prev, saved ?? makeLocalError(sessionId, errorContent)]);
        }
      })
      .catch(() => {
        setMessages((prev) => [...prev, saved ?? makeLocalError(sessionId, errorContent)]);
      });
  });
}

function appendStreamResult(
  sessionId: string,
  finalContent: string | null,
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>,
  signal: AbortSignal,
) {
  if (finalContent) {
    setMessages(prev => {
      const alreadyExists = prev.some(m => m.role === 'assistant' && m.content === finalContent);
      if (alreadyExists) return prev;
      const tempId = 'stream-' + Date.now();
      const tempMessage: Message = {
        id: tempId,
        session_id: sessionId,
        role: 'assistant',
        content: finalContent,
        created_at: new Date().toISOString(),
      };
      transferPendingToMessage(tempId);
      return [...prev, tempMessage];
    });
  }

  setTimeout(() => {
    fetch(`/api/chat/sessions/${sessionId}/messages?limit=50`, { signal })
      .then(res => res.ok ? res.json() : null)
      .then(data => {
        if (!data?.messages) return;
        const last = data.messages[data.messages.length - 1];
        if (last?.role === 'assistant' && last._rowid) {
          setMessages(prev => {
            const idx = prev.length - 1;
            const m = prev[idx];
            if (m && !m._rowid && m.role === 'assistant') {
              const copy = [...prev];
              copy[idx] = { ...m, id: last.id, _rowid: last._rowid };
              return copy;
            }
            return prev;
          });
        }
      })
      .catch(() => {});
  }, 200);
}

export function useStreamSubscription({
  sessionId,
  setStreamSnapshot,
  setStreamingSessionId,
  setPendingApprovalSessionId,
  setMessages,
}: UseStreamSubscriptionOpts): void {
  const { t } = useTranslation();

  useEffect(() => {
    const abortController = new AbortController();

    const existing = getSnapshot(sessionId);
    if (existing) {
      setStreamSnapshot(existing);
      if (existing.phase === 'active') {
        setStreamingSessionId(sessionId);
      }
      if (existing.pendingPermission && !existing.permissionResolved) {
        setPendingApprovalSessionId(sessionId);
      }
      if (existing.phase !== 'active' && existing.errorCode) {
        const errorContent = buildErrorContent(existing, t);
        if (errorContent) {
          handleStreamError(sessionId, errorContent, setMessages, abortController.signal);
        }
        clearSnapshot(sessionId);
      } else if (existing.phase !== 'active' && existing.finalMessageContent) {
        appendStreamResult(sessionId, existing.finalMessageContent, setMessages, abortController.signal);
        clearSnapshot(sessionId);
      }
    } else {
      setStreamSnapshot(null);
    }

    const unsubscribe = subscribe(sessionId, (event) => {
      setStreamSnapshot(event.snapshot);

      if (event.type === 'phase-changed') {
        if (event.snapshot.phase === 'active') {
          setStreamingSessionId(sessionId);
        } else {
          setStreamingSessionId('');
          setPendingApprovalSessionId('');
        }
      }
      if (event.type === 'permission-request') {
        setPendingApprovalSessionId(sessionId);
      }
      if (event.type === 'completed') {
        setStreamingSessionId('');
        setPendingApprovalSessionId('');

        const { snapshot } = event;

        if (snapshot.errorCode) {
          const errorContent = buildErrorContent(snapshot, t);
          if (errorContent) {
            handleStreamError(sessionId, errorContent, setMessages, abortController.signal);
          } else {
            setMessages((prev) => [...prev, makeLocalError(sessionId, snapshot.error ?? 'Unknown error')]);
          }
          clearSnapshot(sessionId);
          return;
        }

        appendStreamResult(sessionId, snapshot.finalMessageContent, setMessages, abortController.signal);
        clearSnapshot(sessionId);
      }
    });

    return () => {
      unsubscribe();
      abortController.abort();
    };
  }, [sessionId, setStreamingSessionId, setPendingApprovalSessionId, setStreamSnapshot, setMessages, t]);
}
