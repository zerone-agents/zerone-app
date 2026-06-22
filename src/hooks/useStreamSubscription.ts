import { useEffect, startTransition } from 'react';
import type { Message, SessionStreamSnapshot } from '@/types';
import {
  subscribe,
  getSnapshot,
  clearSnapshot,
} from '@/lib/stream-session-manager';
import { useTranslation } from '@/hooks/useTranslation';
import { getSessionCache, setSessionCache } from '@/lib/session-cache';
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
  preserveTempMessages: boolean = false,
) {
  if (preserveTempMessages) {
    setMessages((prev) => [...prev, makeLocalError(sessionId, errorContent)]);
    persistErrorToDb(sessionId, errorContent).catch(() => {});
    return;
  }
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
      startTransition(() => {
        setStreamSnapshot(existing);
      });
      if (existing.phase === 'active') {
        setStreamingSessionId(sessionId);
      }
      if (existing.pendingPermission && !existing.permissionResolved) {
        setPendingApprovalSessionId(sessionId);
      }
      if (existing.phase !== 'active' && existing.errorCode) {
        const errorContent = buildErrorContent(existing, t);
        if (errorContent) {
          const isSessionBusy = existing.errorCode === 'streamError.sessionBusy';
          handleStreamError(sessionId, errorContent, setMessages, abortController.signal, isSessionBusy);
        }
        clearSnapshot(sessionId);
        startTransition(() => {
          setStreamSnapshot(null);
        });
      }
    } else {
      startTransition(() => {
        setStreamSnapshot(null);
      });
    }

    const unsubscribe = subscribe(sessionId, (event) => {
      startTransition(() => {
        setStreamSnapshot(event.snapshot);
      });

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
            const isSessionBusy = snapshot.errorCode === 'streamError.sessionBusy';
            handleStreamError(sessionId, errorContent, setMessages, abortController.signal, isSessionBusy);
          } else {
            setMessages((prev) => [...prev, makeLocalError(sessionId, snapshot.error ?? 'Unknown error')]);
          }
          clearSnapshot(sessionId);
          return;
        }

        const isStopped = snapshot.phase === 'stopped';

        if (isStopped && snapshot.finalMessageContent) {
          const localAssistant: Message = {
            id: 'assistant-local-' + Date.now(),
            session_id: sessionId,
            role: 'assistant',
            content: snapshot.finalMessageContent,
            created_at: new Date().toISOString(),
          };
          const errorMsg = t('streamError.generationStopped' as Parameters<typeof t>[0]);
          const localError = makeLocalError(sessionId, errorMsg);
          setMessages((prev) => [...prev, localAssistant, localError]);
          clearSnapshot(sessionId);
          startTransition(() => {
            setStreamSnapshot(null);
          });
          persistErrorToDb(sessionId, errorMsg).catch(() => {});
          setTimeout(() => {
            fetch(`/api/chat/sessions/${sessionId}/messages?limit=50`, { signal: abortController.signal })
              .then(res => res.ok ? res.json() : null)
              .then(data => {
                if (data?.messages) {
                  setMessages(data.messages);
                  const existing = getSessionCache(sessionId);
                  if (existing) {
                    setSessionCache(sessionId, { ...existing, messages: data.messages });
                  }
                }
              })
              .catch(() => {});
          }, 5000);
          return;
        }

        setTimeout(() => {
          fetch(`/api/chat/sessions/${sessionId}/messages?limit=50`, { signal: abortController.signal })
            .then(res => res.ok ? res.json() : null)
            .then(data => {
              if (!data?.messages) return;
              if (isStopped) {
                const errorMsg = t('streamError.generationStopped' as Parameters<typeof t>[0]);
                const hasStoppedError = data.messages.some(
                  (m: Message) => m.role === 'error' && m.content === errorMsg,
                );
                if (!hasStoppedError) {
                  persistErrorToDb(sessionId, errorMsg);
                  data.messages.push(makeLocalError(sessionId, errorMsg));
                }
              }
              setMessages(data.messages);
              const existing = getSessionCache(sessionId);
              if (existing) {
                setSessionCache(sessionId, { ...existing, messages: data.messages });
              }
              clearSnapshot(sessionId);
              startTransition(() => {
                setStreamSnapshot(null);
              });
            })
            .catch(() => {});
        }, isStopped ? 1500 : 200);
      }
    });

    return () => {
      unsubscribe();
      abortController.abort();
    };
  }, [sessionId, setStreamingSessionId, setPendingApprovalSessionId, setStreamSnapshot, setMessages, t]);
}
