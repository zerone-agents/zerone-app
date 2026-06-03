'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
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

async function fetchSessionMeta(sessionId: string): Promise<{ title: string; projectName: string }> {
  try {
    const res = await fetch(`/api/chat/sessions/${sessionId}`);
    if (!res.ok) return { title: '', projectName: '' };
    const data = await res.json();
    return {
      title: data.session?.title || '',
      projectName: data.session?.project_name || '',
    };
  } catch {
    return { title: '', projectName: '' };
  }
}

export function useSessionNotifications(activeSessionId: string) {
  const router = useRouter();
  const isFocused = useWindowFocus();
  const [currentNotification, setCurrentNotification] = useState<NotificationItem | null>(null);
  const activeSessionIdRef = useRef(activeSessionId);

  const syncCurrent = useCallback(() => {
    setCurrentNotification(getCurrent());
  }, []);

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
    const cur = getCurrent();
    if (cur && cur.sessionId === activeSessionId) {
      removeNotification(cur.id);
      requestAnimationFrame(() => syncCurrent());
    }
  }, [activeSessionId, syncCurrent]);

  const isFocusedRef = useRef(isFocused);

  useEffect(() => {
    isFocusedRef.current = isFocused;
  }, [isFocused]);

  const handleNavigate = useCallback((sessionId: string) => {
    removeNotification(getCurrent()?.id ?? '');
    syncCurrent();
    router.push(`/chat/${sessionId}`);
  }, [router, syncCurrent]);

  useEffect(() => {
    const api = window.electronAPI;

    const resolveTitle = (sessionId: string, item: NotificationItem) => {
      fetchSessionMeta(sessionId).then(({ title, projectName }) => {
        if (getCurrent()?.id === item.id) {
          getCurrent()!.sessionTitle = title;
          getCurrent()!.projectName = projectName;
          syncCurrent();
        }
      });
    };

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

        const toolName = perm.toolName || 'Tool';
        let preview = '';
        const toolInput = perm.toolInput;
        if (toolInput && typeof toolInput === 'object') {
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

        if (!isFocusedRef.current && api?.notification?.show) {
          api.notification.show({
            title: `${item.summary} · ${sessionId}`,
            body: sessionId,
            sessionId,
          });
        } else {
          enqueueNotification(item);
          resolveTitle(sessionId, item);
          syncCurrent();
        }
      }

      if (snap.permissionResolved && getCurrent()?.id?.startsWith('perm-')) {
        const cur = getCurrent();
        if (cur?.sessionId === sessionId) {
          removeNotification(cur.id);
          syncCurrent();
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
        sessionTitle: '',
        projectName: '',
        summary: detail.question?.slice(0, 60) || 'Question',
        timestamp: Date.now(),
      };

      if (!isFocusedRef.current && api?.notification?.show) {
        api.notification.show({
          title: `${item.summary} · ${sessionId}`,
          body: sessionId,
          sessionId,
        });
      } else {
        enqueueNotification(item);
        resolveTitle(sessionId, item);
        syncCurrent();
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
  }, [handleNavigate, syncCurrent]);

  return { currentNotification, handleNavigate };
}
