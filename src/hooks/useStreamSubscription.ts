import { useEffect, useRef } from 'react';
import type { Message, MessagesResponse, SessionStreamSnapshot } from '@/types';
import {
  subscribe,
  getSnapshot,
  clearSnapshot,
  isStreamActive,
  resumeStream,
} from '@/lib/stream-session-manager';
import type { StartStreamParams } from '@/lib/stream-session-manager/stream-blocks';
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
        // A newer stream has taken over (queue drained the next round). It will
        // finalize the latest DB state on its own completion, so skip entirely:
        // not overwrite (would drop the just-sent temp user) nor merge (would
        // duplicate it). The new round owns the state from here.
        if (isStreamActive(sessionId)) return;
        // This round owns finalization. Only wait for the assistant row when this
        // round actually produced one — a stopped/empty round has no assistant to
        // wait for, so accept the snapshot as-is; otherwise we'd retry forever
        // and never finalize the user message's rowid.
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

  useEffect(() => {
    const abortController = new AbortController();
    const SNAPSHOT_THROTTLE_MS = 100;
    let snapshotTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingSnapshot: SessionStreamSnapshot | null = null;

    console.log('[useStreamSubscription] init sessionId:', sessionId);

    const existing = getSnapshot(sessionId);
    console.log('[useStreamSubscription] local snapshot sessionId:', sessionId, 'existing:', existing ? { phase: existing.phase, startedAt: existing.startedAt } : null);

    const flushSnapshot = () => {
      snapshotTimer = null;
      const snapshot = pendingSnapshot;
      pendingSnapshot = null;
      if (snapshot) {
        setStreamSnapshot(snapshot);
      }
    };

    const scheduleSnapshot = (snapshot: SessionStreamSnapshot) => {
      pendingSnapshot = snapshot;
      if (snapshotTimer) return;
      snapshotTimer = setTimeout(flushSnapshot, SNAPSHOT_THROTTLE_MS);
    };

    if (existing) {
      activeStreamStartedAtRef.current = existing.startedAt || 0;
      if (existing.phase === 'active' || existing.phase === 'reconnecting') {
        // 仍在 streaming（或正在重连）：恢复实时 streaming UI
        scheduleSnapshot(existing);
        setStreamingSessionId(sessionId);
        if (existing.pendingPermission && !existing.permissionResolved) {
          setPendingApprovalSessionId(sessionId);
        }
      } else {
        // 已完成（completed/stopped/error）：snapshot 已过期，streamingBlocks 不应残留。
        // 切回时 ChatView 的 initializedRef 已用 cache 初始化 messages，但 cache 可能
        // 不含最终 assistant（切走时 fetch 被 abort 导致 cache 未更新），而 initializedRef
        // 永久锁会阻止 page revalidate 的权威更新传入。这里直接用 ChatView 的 setMessages
        // 从 DB 同步，绕过该限制，避免「streamingBlocks 顶替显示 → 发新消息后输出消失」的 bug。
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
      // 刷新/切回后本地没有缓存：查询后端是否有仍在运行的 stream，有则立刻显示
      // streaming / 停止按钮，然后再尝试 resume 接回 SSE。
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
          scheduleSnapshot(reconnectingSnapshot);
          setStreamingSessionId(sessionId);
          console.log('[useStreamSubscription] set reconnecting UI sessionId:', sessionId);

          console.log('[useStreamSubscription] calling resumeStream sessionId:', sessionId);
          resumeStream(sessionId, {
            sessionId,
            content: '',
            mode: '',
            model: '',
            providerId: '',
          } as StartStreamParams, abortController.signal).catch(() => {});
        }
      };

      checkAndResume();
    }

    const isSnapshotCurrent = (snapshot: SessionStreamSnapshot) =>
      !snapshot.startedAt || snapshot.startedAt >= activeStreamStartedAtRef.current;

    const unsubscribe = subscribe(sessionId, (event) => {
      if (event.type === 'phase-changed' && event.snapshot.phase === 'active') {
        activeStreamStartedAtRef.current = event.snapshot.startedAt || Date.now();
      }
      if (event.type !== 'completed' && isSnapshotCurrent(event.snapshot)) {
        scheduleSnapshot(event.snapshot);
      }

      if (event.type === 'phase-changed') {
        if (event.snapshot.phase === 'active' || event.snapshot.phase === 'reconnecting') {
          // Keep streamingSessionId set during reconnect so the UI shows a
          // "reconnecting" indicator rather than dropping to idle/error state.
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

        // Discard any pending throttled snapshot so a stale active/reconnecting
        // snapshot doesn't overwrite the just-cleared completed state.
        if (snapshotTimer) {
          clearTimeout(snapshotTimer);
          snapshotTimer = null;
        }
        pendingSnapshot = null;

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
        return;
      }
    });

    return () => {
      unsubscribe();
      abortController.abort();
      if (snapshotTimer) {
        clearTimeout(snapshotTimer);
        snapshotTimer = null;
      }
      pendingSnapshot = null;
    };
  }, [sessionId, setStreamingSessionId, setPendingApprovalSessionId, setStreamSnapshot, setMessages, t]);
}
