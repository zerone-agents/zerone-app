"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  getSessionStreamSummaries,
  subscribeSessionLifecycle,
  subscribeSessionSummaries,
} from "@/lib/session-stream-store";

const EMPTY_SET = new Set<string>();

export function useCronHandler(activeSessionId?: string) {
  const [completedSessions, setCompletedSessions] = useState<Set<string>>(EMPTY_SET);
  const summaries = useSyncExternalStore(
    subscribeSessionSummaries,
    getSessionStreamSummaries,
    getSessionStreamSummaries,
  );
  const activeStreamingSessions = useMemo(() => {
    const ids = [...summaries.values()]
      .filter((summary) => summary.active)
      .map((summary) => summary.sessionId);
    return ids.length > 0 ? new Set(ids) : EMPTY_SET;
  }, [summaries]);
  const pendingApprovalSessionIds = useMemo(() => {
    const ids = [...summaries.values()]
      .filter((summary) => summary.needsApproval)
      .map((summary) => summary.sessionId);
    return ids.length > 0 ? new Set(ids) : EMPTY_SET;
  }, [summaries]);
  const pendingQuestionSessionIds = useMemo(() => {
    const ids = [...summaries.values()]
      .filter((summary) => summary.hasPendingQuestion)
      .map((summary) => summary.sessionId);
    return ids.length > 0 ? new Set(ids) : EMPTY_SET;
  }, [summaries]);

  useEffect(() => {
    return subscribeSessionLifecycle((event) => {
      if (event.type === 'completed' && event.sessionId !== activeSessionId) {
        setCompletedSessions(prev => {
          if (prev.has(event.sessionId)) return prev;
          const next = new Set(prev);
          next.add(event.sessionId);
          return next;
        });
      }
    });
  }, [activeSessionId]);

  const markSessionRead = useCallback((sessionId: string) => {
    setCompletedSessions(prev => {
      if (!prev.has(sessionId)) return prev;
      const next = new Set(prev);
      next.delete(sessionId);
      return next;
    });
  }, []);

  return {
    activeStreamingSessions,
    pendingApprovalSessionIds,
    pendingQuestionSessionIds,
    completedSessions,
    markSessionRead,
  };
}
