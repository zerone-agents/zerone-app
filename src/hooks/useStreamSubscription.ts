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
  subscribeSessionView,
  subscribeSessionReconciled,
  getSessionGenerationId,
  isLiveSessionSnapshot,
} from '@/lib/session-stream-store';
import { subscribeLiveSession, setLiveForeground } from '@/lib/live-stream/browser-runtime';
import { mergeLiveMessages } from '@/lib/live-stream/reconcile-cache';
import { isFinalizedStreamGeneration } from '@/lib/stream-generation';
import { useTranslation } from '@/hooks/useTranslation';
import { getSessionCache, setSessionCache } from '@/lib/session-cache';
import { MESSAGE_PAGE_SIZE } from '@/lib/constants';
import {
  appendStreamErrorMessage,
  makeStreamErrorMessage,
  reconcileStreamErrorMessage,
} from '@/lib/stream-error-message';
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
  generationId: number,
): Promise<Message | null> {
  try {
    const res = await fetch('/api/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: sessionId, role: 'error', content, generation_id: generationId }),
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
  generationId: number,
  preserveTempMessages: boolean = false,
) {
  const localError = makeStreamErrorMessage(sessionId, errorContent, generationId);
  setMessages((prev) => appendStreamErrorMessage(prev, localError));

  if (preserveTempMessages) {
    persistErrorToDb(sessionId, errorContent, generationId).catch(() => {});
    return;
  }
  persistErrorToDb(sessionId, errorContent, generationId).then((saved) => {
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
            setMessages([...data.messages, saved ?? localError]);
          }
        } else {
          if (saved) {
            setMessages((prev) => reconcileStreamErrorMessage(prev, localError.id, saved));
          }
        }
      })
      .catch(() => {
        if (saved) {
          setMessages((prev) => reconcileStreamErrorMessage(prev, localError.id, saved));
        }
      });
  });
}

const FETCH_RETRY_DELAY_MS = 120;
const FETCH_MAX_ATTEMPTS = 4;

function fetchMessagesWithRetry(
  sessionId: string,
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>,
  signal: AbortSignal,
  opts: { errorMsg: string | null; expectAssistant: boolean; generationId: number },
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
            persistErrorToDb(sessionId, errorMsg, opts.generationId).catch(() => {});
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
    const unsubscribeLive = subscribeLiveSession(sessionId, () => {});
    const visibility = () => setLiveForeground(document.visibilityState === 'hidden' ? null : sessionId);
    visibility();
    document.addEventListener('visibilitychange', visibility);
    finalizedStartedAtRef.current = null;
    pumpedStartedAtRef.current = null;

    const existing = getSnapshot(sessionId);

    const publishSnapshot = (snapshot: SessionStreamSnapshot) => {
      startTransition(() => setStreamSnapshot(snapshot));
    };

    const finalizeSnapshot = (snapshot: SessionStreamSnapshot) => {
      if (isLiveSessionSnapshot(sessionId, snapshot)) {
        publishSnapshot(snapshot);
        setStreamingSessionId(''); setPendingApprovalSessionId('');
        return;
      }
      if (isFinalizedStreamGeneration(snapshot.startedAt, finalizedStartedAtRef.current)) return;
      finalizedStartedAtRef.current = snapshot.startedAt;

      setStreamingSessionId('');
      setPendingApprovalSessionId('');

      if (snapshot.errorCode) {
        const errorContent = buildErrorContent(snapshot, t);
        if (errorContent) {
          const isSessionBusy = snapshot.errorCode === 'streamError.sessionBusy';
          handleStreamError(sessionId, errorContent, setMessages, abortController.signal, snapshot.startedAt, isSessionBusy);
        } else {
          setMessages((prev) => [...prev, makeLocalError(sessionId, snapshot.error ?? 'Unknown error')]);
        }
        clearSnapshot(sessionId);
        setStreamSnapshot(null);
        return;
      }

      const isStopped = snapshot.phase === 'stopped';
      const stoppedErrorMsg = isStopped && !snapshot.isUserStopped && !snapshot.isSteered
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

      fetchMessagesWithRetry(sessionId, setMessages, abortController.signal, {
        errorMsg: stoppedErrorMsg,
        expectAssistant: !!snapshot.finalMessageContent,
        generationId: snapshot.startedAt,
      });
    };

    if (existing) {
      activeStreamStartedAtRef.current = existing.startedAt || 0;
      if (existing.phase === 'active' || existing.phase === 'reconnecting') {
        if (isLiveSessionSnapshot(sessionId, existing)) resumeWebSocketStream(sessionId, existing.startedAt);
        publishSnapshot(existing);
        setStreamingSessionId(sessionId);
        if (existing.pendingPermission && !existing.permissionResolved) {
          setPendingApprovalSessionId(sessionId);
        }
      } else {
        finalizeSnapshot(existing);
      }
    } else {
      setStreamSnapshot(null);
      const checkAndResume = async () => {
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
        if (abortController.signal.aborted) return;
        // Live replay or another stream may have populated the store while this
        // fallback request was pending. Never replace it with an empty placeholder.
        if (getSessionSnapshot(sessionId)) return;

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
        if (isLiveSessionSnapshot(sessionId, snapshot)) resumeWebSocketStream(sessionId, snapshot.startedAt);
        if (pumpedStartedAtRef.current !== snapshot.startedAt) {
          pumpedStartedAtRef.current = snapshot.startedAt;
        }
        activeStreamStartedAtRef.current = Math.max(
          activeStreamStartedAtRef.current,
          snapshot.startedAt,
        );
        publishSnapshot(snapshot);
        setStreamingSessionId(sessionId);
        setPendingApprovalSessionId(snapshot.pendingPermission && !snapshot.permissionResolved ? sessionId : '');
      } else if (isLiveSessionSnapshot(sessionId, snapshot)) {
        publishSnapshot(snapshot); setStreamingSessionId(''); setPendingApprovalSessionId('');
      }
    };
    const unsubscribeView = subscribeSessionView(sessionId, pumpSnapshot);
    const unsubscribeReconciled = subscribeSessionReconciled(identity => {
      if (identity.sessionId !== sessionId) return;
      const cached = getSessionCache(sessionId);
      if (cached) setMessages(previous => mergeLiveMessages(previous, cached.messages));
      const snapshot = getSessionSnapshot(sessionId);
      if (getSessionGenerationId(sessionId) === identity.generationId && (!snapshot || isLiveSessionSnapshot(sessionId, snapshot))) {
        setStreamSnapshot(null); setStreamingSessionId(''); setPendingApprovalSessionId('');
      }
    });

    const unsubscribeLifecycle = subscribeSessionLifecycle((event) => {
      if (event.sessionId !== sessionId) return;
      if (event.signal) {
        if (event.type === 'completed') setStreamingSessionId('');
        if (event.type === 'permission-request') setPendingApprovalSessionId(sessionId);
        return;
      }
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
      unsubscribeView(); unsubscribeReconciled(); unsubscribeLive();
      document.removeEventListener('visibilitychange', visibility); setLiveForeground(null);
    };
  }, [sessionId, setStreamingSessionId, setPendingApprovalSessionId, setStreamSnapshot, setMessages, t]);
}
