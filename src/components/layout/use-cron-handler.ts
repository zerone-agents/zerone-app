"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { getActiveSessionIds, getSnapshot } from "@/lib/stream-session-manager";

const EMPTY_SET = new Set<string>();

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const v of a) {
    if (!b.has(v)) return false;
  }
  return true;
}

export function useCronHandler(activeSessionId?: string) {
  const [activeStreamingSessions, setActiveStreamingSessions] = useState<Set<string>>(EMPTY_SET);
  const [pendingApprovalSessionIds, setPendingApprovalSessionIds] = useState<Set<string>>(EMPTY_SET);
  const [completedSessions, setCompletedSessions] = useState<Set<string>>(EMPTY_SET);

  const activeStreamingSessionsRef = useRef<Set<string>>(EMPTY_SET);
  const throttleTimerRef = useRef(0);
  const pendingEventRef = useRef<Event | null>(null);

  useEffect(() => {
    const activeSessionIdRef = { current: activeSessionId };
    activeSessionIdRef.current = activeSessionId;

    const flush = () => {
      throttleTimerRef.current = 0;
      const e = pendingEventRef.current;
      pendingEventRef.current = null;
      if (!e) return;

      const detail = (e as CustomEvent).detail;
      const activeIds = getActiveSessionIds();
      const sessions = activeIds.length > 0 ? new Set(activeIds) : EMPTY_SET;

      setActiveStreamingSessions(prev => {
        if (setsEqual(prev, sessions)) return prev;
        activeStreamingSessionsRef.current = sessions;
        return sessions;
      });

      const approvals = new Set<string>();
      for (const sid of activeIds) {
        const snap = getSnapshot(sid);
        if (snap?.pendingPermission && !snap.permissionResolved) {
          approvals.add(sid);
        }
      }
      const approvalsOrEmpty = approvals.size > 0 ? approvals : EMPTY_SET;
      setPendingApprovalSessionIds(prev => {
        if (setsEqual(prev, approvalsOrEmpty)) return prev;
        return approvalsOrEmpty;
      });

      if (detail?.type === 'completed' && detail?.sessionId) {
        if (detail.sessionId === activeSessionIdRef.current) return;
        setCompletedSessions(prev => {
          if (prev.has(detail.sessionId)) return prev;
          const next = new Set(prev);
          next.add(detail.sessionId);
          return next;
        });
      }
    };

    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      // snapshot-updated 事件频率可能高达 60fps，只影响当前聊天 UI，
      // 不应该驱动全局 AppShell 重新渲染；activeSessions 由 getActiveSessionIds() 实时获取。
      if (detail?.type === 'snapshot-updated') return;
      if (detail?.type === 'completed' || detail?.type === 'permission-request' || detail?.type === 'user-question') {
        pendingEventRef.current = e;
        flush();
        return;
      }
      pendingEventRef.current = e;
      if (!throttleTimerRef.current) {
        throttleTimerRef.current = window.setTimeout(flush, 250);
      }
    };
    window.addEventListener('stream-session-event', handler);
    return () => {
      window.removeEventListener('stream-session-event', handler);
      if (throttleTimerRef.current) {
        clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = 0;
      }
    };
  }, [activeSessionId]);

  const markSessionRead = useCallback((sessionId: string) => {
    setCompletedSessions(prev => {
      if (!prev.has(sessionId)) return prev;
      const next = new Set(prev);
      next.delete(sessionId);
      return next;
    });
  }, []);

  return { activeStreamingSessions, pendingApprovalSessionIds, completedSessions, markSessionRead };
}
