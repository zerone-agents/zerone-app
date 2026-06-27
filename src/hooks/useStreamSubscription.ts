import { useEffect, startTransition } from 'react';
import type { Message, MessagesResponse, SessionStreamSnapshot } from '@/types';
import {
  subscribe,
  getSnapshot,
  clearSnapshot,
  isStreamActive,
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

const FETCH_RETRY_DELAY_MS = 120;
const FETCH_MAX_ATTEMPTS = 4;

function mergeFreshMessages(prev: Message[], fresh: Message[], sessionId: string): Message[] {
  if (!isStreamActive(sessionId)) return fresh;
  const freshIds = new Set(fresh.map((m) => m.id));
  const freshHasLatestUser = fresh[fresh.length - 1]?.role === 'user';
  const localExtras = freshHasLatestUser
    ? []
    : prev.filter((m) => !freshIds.has(m.id) && m.role === 'user');
  return [...fresh, ...localExtras];
}

function fetchMessagesWithRetry(
  sessionId: string,
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>,
  signal: AbortSignal,
  opts: { errorMsg: string | null },
): void {
  const { errorMsg } = opts;
  let attempt = 0;

  const run = () => {
    attempt += 1;
    fetch(`/api/chat/sessions/${sessionId}/messages?limit=50`, { signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: MessagesResponse | null) => {
        if (signal.aborted) return;
        if (!data?.messages) {
          if (attempt < FETCH_MAX_ATTEMPTS) setTimeout(run, FETCH_RETRY_DELAY_MS);
          return;
        }
        // Normal completion: wait until this round's assistant is persisted (it is
        // written last). The drain path (a new stream already active) is exempt,
        // because the next user message may legitimately be the last row.
        const last = data.messages[data.messages.length - 1];
        if (!isStreamActive(sessionId) && last?.role !== 'assistant') {
          if (attempt < FETCH_MAX_ATTEMPTS) setTimeout(run, FETCH_RETRY_DELAY_MS);
          return;
        }
        let messages = data.messages;
        if (errorMsg) {
          const hasStoppedError = messages.some(
            (m: Message) => m.role === 'error' && m.content === errorMsg,
          );
          if (!hasStoppedError) {
            persistErrorToDb(sessionId, errorMsg).catch(() => {});
            messages = [...messages, makeLocalError(sessionId, errorMsg)];
          }
        }
        setMessages((prev) => mergeFreshMessages(prev, messages, sessionId));
        const existing = getSessionCache(sessionId);
        if (existing) {
          setSessionCache(sessionId, { ...existing, messages });
        }
      })
      .catch(() => {
        if (!signal.aborted && attempt < FETCH_MAX_ATTEMPTS) setTimeout(run, FETCH_RETRY_DELAY_MS);
      });
  };

  run();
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
        const stoppedErrorMsg = isStopped
          ? t('streamError.generationStopped' as Parameters<typeof t>[0])
          : null;

        if (snapshot.finalMessageContent) {
          const localAssistant: Message = {
            id: 'assistant-local-' + Date.now(),
            session_id: sessionId,
            role: 'assistant',
            content: snapshot.finalMessageContent,
            created_at: new Date().toISOString(),
          };
          setMessages((prev) => [...prev, localAssistant]);
        }

        clearSnapshot(sessionId);
        startTransition(() => {
          setStreamSnapshot(null);
        });

        fetchMessagesWithRetry(sessionId, setMessages, abortController.signal, { errorMsg: stoppedErrorMsg });
        return;
      }
    });

    return () => {
      unsubscribe();
      abortController.abort();
    };
  }, [sessionId, setStreamingSessionId, setPendingApprovalSessionId, setStreamSnapshot, setMessages, t]);
}
