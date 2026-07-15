import { startTransition, useEffect, useRef } from 'react';
import type { Message, MessagesResponse, SessionStreamSnapshot } from '@/types';
import {
  getSnapshot,
  clearSnapshot,
  isStreamActive,
  resumeWebSocketStream,
} from '@/lib/stream-session-manager';
import {
  getSessionSnapshot,
  subscribeSessionLifecycle,
} from '@/lib/session-stream-store';
import { isFinalizedStreamGeneration } from '@/lib/stream-generation';
import { useTranslation } from '@/hooks/useTranslation';
import { getSessionCache, setSessionCache } from '@/lib/session-cache';
import { MESSAGE_PAGE_SIZE } from '@/lib/constants';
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
    fetch(`/api/chat/sessions/${sessionId}/messages?limit=${MESSAGE_PAGE_SIZE}`, { signal })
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

function fetchMessagesWithRetry(
  sessionId: string,
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>,
  signal: AbortSignal,
  opts: { errorMsg: string | null; expectAssistant: boolean },
): void {
  const { errorMsg, expectAssistant } = opts;
  let attempt = 0;

  const run = () => {
    attempt += 1;
    fetch(`/api/chat/sessions/${sessionId}/messages?limit=${MESSAGE_PAGE_SIZE}`, { signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: MessagesResponse | null) => {
        if (signal.aborted) return;
        if (!data?.messages) {
          if (attempt < FETCH_MAX_ATTEMPTS) setTimeout(run, FETCH_RETRY_DELAY_MS);
          return;
        }
        if (isStreamActive(sessionId)) return;
        const last = data.messages[data.messages.length - 1];
        if (expectAssistant && last?.role !== 'assistant') {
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
        setMessages(messages);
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
  const activeStreamStartedAtRef = useRef<number>(0);
  const finalizedStartedAtRef = useRef<number | null>(null);
  const pumpedStartedAtRef = useRef<number | null>(null);

  useEffect(() => {
    const abortController = new AbortController();
    const UI_PUMP_INTERVAL_MS = 100;
    finalizedStartedAtRef.current = null;
    pumpedStartedAtRef.current = null;

    console.log('[useStreamSubscription] init sessionId:', sessionId);

    const existing = getSnapshot(sessionId);
    console.log('[useStreamSubscription] local snapshot sessionId:', sessionId, 'existing:', existing ? { phase: existing.phase, startedAt: existing.startedAt } : null);

    const publishSnapshot = (snapshot: SessionStreamSnapshot) => {
      startTransition(() => setStreamSnapshot(snapshot));
    };

    const finalizeSnapshot = (snapshot: SessionStreamSnapshot) => {
      if (isFinalizedStreamGeneration(snapshot.startedAt, finalizedStartedAtRef.current)) return;
      finalizedStartedAtRef.current = snapshot.startedAt;
      console.log('[stream-trace] ui finalize generation', {
        sessionId,
        phase: snapshot.phase,
        startedAt: snapshot.startedAt,
      });

      setStreamingSessionId('');
      setPendingApprovalSessionId('');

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
      const stoppedErrorMsg = isStopped && !snapshot.isUserStopped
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
      setStreamSnapshot(null);

      fetchMessagesWithRetry(sessionId, setMessages, abortController.signal, { errorMsg: stoppedErrorMsg, expectAssistant: !!snapshot.finalMessageContent });
    };

    if (existing) {
      activeStreamStartedAtRef.current = existing.startedAt || 0;
      if (existing.phase === 'active' || existing.phase === 'reconnecting') {
        publishSnapshot(existing);
        setStreamingSessionId(sessionId);
        if (existing.pendingPermission && !existing.permissionResolved) {
          setPendingApprovalSessionId(sessionId);
        }
      } else {
        if (existing.errorCode) {
          const errorContent = buildErrorContent(existing, t);
          if (errorContent) {
            const isSessionBusy = existing.errorCode === 'streamError.sessionBusy';
            handleStreamError(sessionId, errorContent, setMessages, abortController.signal, isSessionBusy);
          } else {
            setMessages((prev) => [...prev, makeLocalError(sessionId, existing.error ?? 'Unknown error')]);
          }
        } else {
          const isStopped = existing.phase === 'stopped';
          const stoppedErrorMsg = isStopped && !existing.isUserStopped
            ? t('streamError.generationStopped' as Parameters<typeof t>[0])
            : null;
          fetchMessagesWithRetry(sessionId, setMessages, abortController.signal, {
            errorMsg: stoppedErrorMsg,
            expectAssistant: !!existing.finalMessageContent,
          });
        }
        clearSnapshot(sessionId);
        setStreamSnapshot(null);
      }
    } else {
      setStreamSnapshot(null);
      const checkAndResume = async () => {
        console.log('[useStreamSubscription] checking stream-status sessionId:', sessionId);
        let status: {
          active?: boolean;
          startedAt?: number;
          registryActive?: boolean;
        } = { active: false };
        try {
          const res = await fetch(`/api/chat/sessions/${encodeURIComponent(sessionId)}/stream-status`, {
            signal: abortController.signal,
          });
          if (res.ok) {
            status = await res.json() as {
              active?: boolean;
              startedAt?: number;
              registryActive?: boolean;
            };
          }
        } catch {
          // best effort
        }
        console.log('[useStreamSubscription] stream-status result sessionId:', sessionId, 'status:', status);
        if (abortController.signal.aborted) return;

        if (status.active && status.registryActive) {
          activeStreamStartedAtRef.current = status.startedAt || Date.now();
          const reconnectingSnapshot: SessionStreamSnapshot = {
            sessionId,
            phase: 'reconnecting',
            streamingContent: '',
            streamingReasoning: '',
            streamingBlocks: [],
            toolUses: [],
            toolResults: [],
            streamingToolOutput: '',
            statusText: 'reconnecting',
            pendingPermission: null,
            permissionResolved: null,
            startedAt: status.startedAt || Date.now(),
            completedAt: null,
            error: null,
            errorCode: null,
            errorParams: null,
            finalMessageContent: null,
            pendingQuestions: [],
          };
          publishSnapshot(reconnectingSnapshot);
          setStreamingSessionId(sessionId);
          console.log('[useStreamSubscription] set reconnecting UI sessionId:', sessionId);

          console.log('[useStreamSubscription] subscribing via WebSocket sessionId:', sessionId);
          resumeWebSocketStream(sessionId, status.startedAt);
        }
      };

      checkAndResume();
    }

    const pumpSnapshot = () => {
      if (document.visibilityState === 'hidden') return;
      const snapshot = getSessionSnapshot(sessionId);
      if (!snapshot || isFinalizedStreamGeneration(
        snapshot.startedAt,
        finalizedStartedAtRef.current,
      )) return;
      if (snapshot.startedAt && snapshot.startedAt < activeStreamStartedAtRef.current) return;
      if (snapshot.phase === 'active' || snapshot.phase === 'reconnecting') {
        if (pumpedStartedAtRef.current !== snapshot.startedAt) {
          console.log('[stream-trace] ui pump generation', {
            sessionId,
            phase: snapshot.phase,
            startedAt: snapshot.startedAt,
            previousStartedAt: pumpedStartedAtRef.current,
          });
          pumpedStartedAtRef.current = snapshot.startedAt;
        }
        activeStreamStartedAtRef.current = Math.max(
          activeStreamStartedAtRef.current,
          snapshot.startedAt,
        );
        publishSnapshot(snapshot);
        setStreamingSessionId(sessionId);
      }
    };
    const pumpTimer = setInterval(pumpSnapshot, UI_PUMP_INTERVAL_MS);

    const unsubscribeLifecycle = subscribeSessionLifecycle((event) => {
      if (event.sessionId !== sessionId) return;
      if (event.type === 'permission-request') {
        publishSnapshot(event.snapshot);
        setPendingApprovalSessionId(sessionId);
      }
      if (event.type === 'completed') {
        finalizeSnapshot(event.snapshot);
      }
    });

    return () => {
      unsubscribeLifecycle();
      abortController.abort();
      clearInterval(pumpTimer);
    };
  }, [sessionId, setStreamingSessionId, setPendingApprovalSessionId, setStreamSnapshot, setMessages, t]);
}
