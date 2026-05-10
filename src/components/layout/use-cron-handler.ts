"use client";

import { useState, useEffect, useRef } from "react";
import { getActiveSessionIds, getSnapshot } from "@/lib/stream-session-manager";

const EMPTY_SET = new Set<string>();

export function useCronHandler() {
  const [activeStreamingSessions, setActiveStreamingSessions] = useState<Set<string>>(EMPTY_SET);
  const [pendingApprovalSessionIds, setPendingApprovalSessionIds] = useState<Set<string>>(EMPTY_SET);

  const activeStreamingSessionsRef = useRef<Set<string>>(EMPTY_SET);

  useEffect(() => {
    const handler = () => {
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
    };
    window.addEventListener('stream-session-event', handler);
    return () => window.removeEventListener('stream-session-event', handler);
  }, []);

  return { activeStreamingSessions, pendingApprovalSessionIds };
}
