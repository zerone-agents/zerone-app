'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useAppRouter } from '@/hooks/useAppRouter';
import { useTranslation } from '@/hooks/useTranslation';
import {
  enqueueNotification,
  removeNotification,
  removeNotificationsForSession,
  clearQueue,
  getCurrent,
  updateCurrent,
  type NotificationItem,
} from '@/lib/notification-queue';
import { shouldEnqueueInAppNotification } from '@/lib/session-notification-policy';
import { subscribeSessionLifecycle } from '@/lib/session-stream-store';
import { getSessionCache } from '@/lib/session-cache';
import { formatStreamSignalError, getStreamSignalError } from '@/lib/live-stream/signal-error';

export type { NotificationItem };

async function fetchSessionMeta(sessionId: string): Promise<{ title: string; projectName: string }> {
  try {
    const res = await fetch(`/api/chat/sessions/${sessionId}`);
    if (!res.ok) return { title: '', projectName: '' };
    const data = await res.json();
    return {
      title: data.session?.title || '',
      projectName: data.session?.project_name || '',
    };
  } catch (err) {
    console.warn('[fetchSessionMeta] failed', sessionId, err);
    return { title: '', projectName: '' };
  }
}

export function useSessionNotifications(activeSessionId: string, onSessionRead?: (sessionId: string) => void) {
  const router = useAppRouter();
  const { t } = useTranslation();
  const [currentNotification, setCurrentNotification] = useState<NotificationItem | null>(null);
  const activeSessionIdRef = useRef(activeSessionId);
  const tRef = useRef(t);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const syncCurrent = useCallback(() => {
    setCurrentNotification(getCurrent());
  }, []);

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
    if (removeNotificationsForSession(activeSessionId)) {
      requestAnimationFrame(() => syncCurrent());
    }
  }, [activeSessionId, syncCurrent]);

  const handleNavigate = useCallback((sessionId: string): boolean => {
    if (!router.push(`/chat/${sessionId}`)) return false;
    if (removeNotificationsForSession(sessionId)) {
      syncCurrent();
    }
    onSessionRead?.(sessionId);
    return true;
  }, [router, syncCurrent, onSessionRead]);

  useEffect(() => {
    const api = window.electronAPI;

    const unsubscribeLifecycle = subscribeSessionLifecycle((event) => {
      const sessionId = event.sessionId;
      const snap = event.snapshot;
      if (event.signal) {
        const signal = event.signal;
        const type = signal.kind === 'permission' ? 'permission' : signal.kind === 'question' ? 'question' : 'completed';
        const label = tRef.current(signal.reason === 'server-restart' ? 'chat.error.streamInterrupted' : type === 'permission' ? 'notification.permissionRequest'
          : type === 'question' ? 'notification.userQuestion' : signal.summary.phase === 'error' ? 'notification.failed'
            : signal.summary.phase === 'stopped' ? 'notification.stopped' : 'notification.completed');
        const title = getSessionCache(sessionId)?.sessionInfo.title || '';
        const summary = signal.kind === 'failed'
          ? formatStreamSignalError(signal.failure ?? getStreamSignalError({
            error: signal.preview ?? null, errorCode: null, errorParams: null,
          }), tRef.current, label)
          : signal.preview || label;
        const item: NotificationItem = { id: `stream-${signal.generationId}-${signal.eventId}`, type, sessionId,
          sessionTitle: title, projectName: '', summary, timestamp: Date.now() };
        if (shouldEnqueueInAppNotification(sessionId, activeSessionIdRef.current)) { enqueueNotification(item); syncCurrent(); }
        // Enqueue native notification before returning the control ACK; metadata fetching is not a delivery barrier.
        void api?.notification?.show?.({ title: title ? `${label} - ${title}` : label, body: item.summary, sessionId });
        void fetchSessionMeta(sessionId).then(({ title: sessionTitle, projectName }) => {
          updateCurrent(current => current.id === item.id ? { ...current, sessionTitle, projectName } : current);
          syncCurrent();
        });
        return;
      }

      if (event.type === 'permission-request') {
        const perm = snap.pendingPermission;
        if (!perm) return;

        const isActiveSession = sessionId === activeSessionIdRef.current;

        const typeLabel = tRef.current('notification.permissionRequest');
        const toolName = perm.toolName || 'Tool';
        let preview = '';
        const toolInput = perm.toolInput;
        if (typeof toolInput === 'string') {
          try { const p = JSON.parse(toolInput); preview = p.command?.slice(0, 40) || p.file_path || p.path || ''; } catch { /* ignore */ }
        } else if (toolInput && typeof toolInput === 'object') {
          const inp = toolInput as Record<string, unknown>;
          preview = (inp.command as string)?.slice(0, 40)
            || (inp.file_path as string)
            || (inp.path as string)
            || (inp.notebook_path as string)
            || '';
        }
        const summary = perm.description
          ? `${toolName}: ${perm.description}`
          : preview ? `${toolName}: ${preview}` : toolName;

        const item: NotificationItem = {
          id: `perm-${perm.permissionRequestId}`,
          type: 'permission',
          sessionId,
          sessionTitle: '',
          projectName: '',
          summary,
          timestamp: Date.now(),
        };

        if (!isActiveSession) {
          enqueueNotification(item);
          syncCurrent();
        }

        fetchSessionMeta(sessionId).then(({ title, projectName }) => {
          if (!isActiveSession && getCurrent()?.id === item.id) {
            getCurrent()!.sessionTitle = title;
            getCurrent()!.projectName = projectName;
            syncCurrent();
          }

          if (api?.notification?.show) {
            api.notification.show({
              title: `${typeLabel} · ${projectName || tRef.current('chatList.noProject')}${title ? ` - ${title}` : ''}`,
              body: summary,
              sessionId,
            });
          }
        });
      }

      if (snap.permissionResolved && getCurrent()?.id?.startsWith('perm-')) {
        const cur = getCurrent();
        if (cur?.sessionId === sessionId) {
          removeNotification(cur.id);
          syncCurrent();
        }
      }

      if (event.type === 'user-question') {
        const questions = snap.pendingQuestions;
        if (!questions || questions.length === 0) return;

        const latest = questions[questions.length - 1];
        const isActiveSession = sessionId === activeSessionIdRef.current;

        const item: NotificationItem = {
          id: `q-${latest.questionId}`,
          type: 'question',
          sessionId,
          sessionTitle: '',
          projectName: '',
          summary: latest.question?.slice(0, 60) || 'Question',
          timestamp: Date.now(),
        };

        if (!isActiveSession) {
          enqueueNotification(item);
          syncCurrent();
        }

        const questionLabel = tRef.current('notification.userQuestion');
        fetchSessionMeta(sessionId).then(({ title, projectName }) => {
          if (!isActiveSession && getCurrent()?.id === item.id) {
            getCurrent()!.sessionTitle = title;
            getCurrent()!.projectName = projectName;
            syncCurrent();
          }

          if (api?.notification?.show) {
            api.notification.show({
              title: `${questionLabel} · ${projectName || tRef.current('chatList.noProject')}${title ? ` - ${title}` : ''}`,
              body: item.summary,
              sessionId,
            });
          }
        });
      }

      if (event.type === 'completed') {
        const isActiveSession = sessionId === activeSessionIdRef.current;
        const completedLabel = tRef.current('notification.completed');
        const item: NotificationItem = {
          id: `completed-${sessionId}`,
          type: 'completed',
          sessionId,
          sessionTitle: '',
          projectName: '',
          summary: completedLabel,
          timestamp: Date.now(),
        };

        if (shouldEnqueueInAppNotification(sessionId, activeSessionIdRef.current)) {
          enqueueNotification(item);
          syncCurrent();
        }

        fetchSessionMeta(sessionId).then(({ title, projectName }) => {
          if (!isActiveSession) {
            updateCurrent((cur) =>
              cur?.id === item.id
                ? { ...cur, sessionTitle: title, projectName }
                : cur
            );
            syncCurrent();
          }

          if (api?.notification?.show) {
            api.notification.show({
              title: `${completedLabel} · ${projectName || tRef.current('chatList.noProject')}${title ? ` - ${title}` : ''}`,
              body: completedLabel,
              sessionId,
            });
          }
        });
      }
    });

    let unsubscribeClick: (() => void) | undefined;
    if (api?.notification?.onClick) {
      unsubscribeClick = api.notification.onClick(({ sessionId }) => {
        handleNavigate(sessionId);
      });
    }

    return () => {
      unsubscribeLifecycle();
      clearQueue();
      unsubscribeClick?.();
    };
  }, [handleNavigate, syncCurrent]);

  return { currentNotification, handleNavigate };
}
