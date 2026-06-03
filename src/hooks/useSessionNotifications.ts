'use client';

import { useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useWindowFocus } from './useWindowFocus';
import {
  enqueueNotification,
  removeNotification,
  clearQueue,
  getCurrent,
  type NotificationItem,
} from '@/lib/notification-queue';
import { getSnapshot } from '@/lib/stream-session-manager';

export type { NotificationItem };

export function useSessionNotifications(activeSessionId: string) {
  const router = useRouter();
  const isFocused = useWindowFocus();
  const activeSessionIdRef = useRef(activeSessionId);

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);

  const isFocusedRef = useRef(isFocused);

  useEffect(() => {
    isFocusedRef.current = isFocused;
  }, [isFocused]);

  const handleNavigate = useCallback((sessionId: string) => {
    removeNotification(getCurrent()?.id ?? '');
    router.push(`/chat/${sessionId}`);
  }, [router]);

  useEffect(() => {
    const api = window.electronAPI;

    const handleStreamEvent = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!detail?.sessionId) return;
      const sessionId: string = detail.sessionId;
      const snap = detail.snapshot ?? getSnapshot(sessionId);
      if (!snap) return;

      if (detail.type === 'permission-request') {
        if (sessionId === activeSessionIdRef.current) return;
        const perm = snap.pendingPermission;
        if (!perm) return;

        const item: NotificationItem = {
          id: `perm-${perm.permissionRequestId}`,
          type: 'permission',
          sessionId,
          sessionTitle: sessionId,
          summary: perm.toolName || 'Tool',
          timestamp: Date.now(),
        };

        if (!isFocusedRef.current && api?.notification?.show) {
          api.notification.show({
            title: `${item.summary} · ${item.sessionTitle}`,
            body: sessionId,
            sessionId,
          });
        } else {
          enqueueNotification(item);
        }
      }

      if (snap.permissionResolved && getCurrent()?.id?.startsWith('perm-')) {
        const cur = getCurrent();
        if (cur?.sessionId === sessionId) {
          removeNotification(cur.id);
        }
      }
    };

    const handleUserQuestion = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!detail) return;
      const sessionId: string = detail.sessionId;
      if (sessionId === activeSessionIdRef.current) return;

      const item: NotificationItem = {
        id: `q-${detail.questionId}`,
        type: 'question',
        sessionId,
        sessionTitle: sessionId,
        summary: detail.question?.slice(0, 60) || 'Question',
        timestamp: Date.now(),
      };

      if (!isFocusedRef.current && api?.notification?.show) {
        api.notification.show({
          title: `${item.summary} · ${item.sessionTitle}`,
          body: sessionId,
          sessionId,
        });
      } else {
        enqueueNotification(item);
      }
    };

    window.addEventListener('stream-session-event', handleStreamEvent);
    window.addEventListener('user-question', handleUserQuestion);

    let unsubscribeClick: (() => void) | undefined;
    if (api?.notification?.onClick) {
      unsubscribeClick = api.notification.onClick(({ sessionId }) => {
        handleNavigate(sessionId);
      });
    }

    return () => {
      window.removeEventListener('stream-session-event', handleStreamEvent);
      window.removeEventListener('user-question', handleUserQuestion);
      clearQueue();
      unsubscribeClick?.();
    };
  }, [handleNavigate]);

  return { currentNotification: getCurrent(), handleNavigate };
}
