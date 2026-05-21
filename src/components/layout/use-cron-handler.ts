"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { getActiveSessionIds, getSnapshot } from "@/lib/stream-session-manager";

const EMPTY_SET = new Set<string>();

export function useCronHandler(activeSessionId?: string) {
  const [activeStreamingSessions, setActiveStreamingSessions] = useState<Set<string>>(EMPTY_SET);
  const [pendingApprovalSessionIds, setPendingApprovalSessionIds] = useState<Set<string>>(EMPTY_SET);
  const [completedSessions, setCompletedSessions] = useState<Set<string>>(EMPTY_SET);

  const activeStreamingSessionsRef = useRef<Set<string>>(EMPTY_SET);

  useEffect(() => {
    const activeSessionIdRef = { current: activeSessionId };
    activeSessionIdRef.current = activeSessionId;

    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      const activeIds = getActiveSessionIds();
      const sessions = activeIds.length > 0 ? new Set(activeIds) : EMPTY_SET;
      setActiveStreamingSessions(sessions);
      activeStreamingSessionsRef.current = sessions;

      const approvals = new Set<string>();
      for (const sid of activeIds) {
        const snap = getSnapshot(sid);
        if (snap?.pendingPermission && !snap.permissionResolved) {
          approvals.add(sid);
        }
      }
      setPendingApprovalSessionIds(approvals.size > 0 ? approvals : EMPTY_SET);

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
    window.addEventListener('stream-session-event', handler);
    return () => window.removeEventListener('stream-session-event', handler);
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
