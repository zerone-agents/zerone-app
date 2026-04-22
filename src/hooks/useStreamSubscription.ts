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
        fetch(`/api/chat/sessions/${sessionId}/messages?limit=50`, { signal: abortController.signal })
          .then(res => res.ok ? res.json() : null)
          .then(data => {
            if (data?.messages) {
              setMessages(data.messages);
              const finalContent = existing.finalMessageContent!;
              if (finalContent.includes('**Error:**')) {
                const lastAssistant = [...data.messages].reverse().find(m => m.role === 'assistant');
                if (!lastAssistant?.content?.includes('**Error:**')) {
                  const errorMsg: Message = {
                    id: 'temp-error-' + Date.now(),
                    session_id: sessionId,
                    role: 'assistant',
                    content: finalContent,
                    created_at: new Date().toISOString(),
                  };
                  transferPendingToMessage(errorMsg.id);
                  setMessages((prev) => [...prev, errorMsg]);
                }
              }
            }
          })
          .catch(() => {
            const assistantMessage: Message = {
              id: 'temp-assistant-' + Date.now(),
              session_id: sessionId,
              role: 'assistant',
              content: existing.finalMessageContent!,
              created_at: new Date().toISOString(),
            };
            transferPendingToMessage(assistantMessage.id);
            setMessages((prev) => [...prev, assistantMessage]);
          });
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

        // Legacy path: finalMessageContent with **Error:**
        fetch(`/api/chat/sessions/${sessionId}/messages?limit=50`, { signal: abortController.signal })
          .then(res => res.ok ? res.json() : null)
          .then(data => {
            if (data?.messages) {
              setMessages(data.messages);
              const finalContent = event.snapshot.finalMessageContent;
              if (finalContent && finalContent.includes('**Error:**')) {
                const lastAssistant = [...data.messages].reverse().find(m => m.role === 'assistant');
                if (!lastAssistant?.content?.includes('**Error:**')) {
                  const errorMsg: Message = {
                    id: 'temp-error-' + Date.now(),
                    session_id: sessionId,
                    role: 'assistant',
                    content: finalContent,
                    created_at: new Date().toISOString(),
                  };
                  transferPendingToMessage(errorMsg.id);
                  setMessages((prev) => [...prev, errorMsg]);
                }
              }
            }
          })
          .catch(() => {
            const finalContent = event.snapshot.finalMessageContent;
            if (finalContent) {
              const assistantMessage: Message = {
                id: 'temp-assistant-' + Date.now(),
                session_id: sessionId,
                role: 'assistant',
                content: finalContent,
                created_at: new Date().toISOString(),
              };
              transferPendingToMessage(assistantMessage.id);
              setMessages((prev) => [...prev, assistantMessage]);
            }
          });

        clearSnapshot(sessionId);
      }
    });

    return () => {
      unsubscribe();
      abortController.abort();
    };
  }, [sessionId, setStreamingSessionId, setPendingApprovalSessionId, setStreamSnapshot, setMessages, t]);
}
