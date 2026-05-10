"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { getActiveSessionIds, getSnapshot, startStream } from "@/lib/stream-session-manager";
import { useCronScheduler } from "@/hooks/useCronScheduler";
import { useTranslation } from "@/hooks/useTranslation";
import { showToast } from "@/hooks/useToast";
import type { CronTask } from "@/types";

const EMPTY_SET = new Set<string>();

export function useCronHandler(streamingSessionId: string) {
  const { t } = useTranslation();
  const [activeStreamingSessions, setActiveStreamingSessions] = useState<Set<string>>(EMPTY_SET);
  const [pendingApprovalSessionIds, setPendingApprovalSessionIds] = useState<Set<string>>(EMPTY_SET);

  const cronExecutionMap = useRef<Map<string, string>>(new Map());
  const activeStreamingSessionsRef = useRef<Set<string>>(EMPTY_SET);

  const handleCronFire = useCallback(async (task: CronTask) => {
    // SSE events only carry cronTaskId — skip when server-side executeHeadless
    // is already handling the execution (task.prompt missing = partial event)
    if (!task.prompt) return;

    console.log("[cron] fired task", task.id, task.prompt);

    try {
      const model = task.model || localStorage.getItem("yione:last-model") || "sonnet";
      const providerId = task.providerId || localStorage.getItem("yione:last-provider-id") || "";
      const workingDir = localStorage.getItem("yione:last-working-directory") || "/";

      const sessionRes = await fetch("/api/chat/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: `[Cron] ${task.prompt.slice(0, 40)}`,
          mode: "code",
          working_directory: workingDir,
          model,
          provider_id: providerId,
          hidden: true,
          permission_profile: "full_access",
          agent_id: task.agentId,
        }),
      });

      if (!sessionRes.ok) {
        const data = await sessionRes.json().catch(() => ({}));
        throw new Error(data.error || `Failed to create hidden session (${sessionRes.status})`);
      }

      const { session } = await sessionRes.json();
      const targetSessionId = session.id;

      if (streamingSessionId === targetSessionId || activeStreamingSessionsRef.current.has(targetSessionId)) {
        console.warn("[cron] skipping fired task because session is busy", {
          taskId: task.id,
          sessionId: targetSessionId,
        });
        return;
      }

      const execRes = await fetch("/api/cron/executions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cron_task_id: task.id,
          session_id: targetSessionId,
          prompt: task.prompt,
        }),
      });
      const { execution } = await execRes.json();

      cronExecutionMap.current.set(targetSessionId, execution.id);

      startStream({
        sessionId: targetSessionId,
        content: task.prompt,
        mode: "code",
        model,
        providerId,
        autoTrigger: true,
      });

      const truncatedPrompt = task.prompt.length > 80 ? `${task.prompt.slice(0, 80)}...` : task.prompt;
      const taskLabel = task.name || truncatedPrompt || task.id;
      showToast({
        type: 'info',
        message: t('cron.fired', { name: taskLabel }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[cron] failed to execute fired task", error);
      showToast({
        type: 'error',
        message: `定时任务触发失败: ${message}`,
      });
    }
  }, [streamingSessionId, t]);

  useCronScheduler(handleCronFire);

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

      for (const [sessionId, executionId] of cronExecutionMap.current) {
        const snap = getSnapshot(sessionId);
        if (snap && snap.phase !== 'active' && snap.startedAt > 0) {
          const status = snap.phase === 'error' ? 'failed' : snap.phase === 'completed' ? 'completed' : 'stopped';
          console.log("[cron] stream completed via global handler, phase:", snap.phase, "execution:", executionId);
          fetch(`/api/cron/executions/${executionId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              status,
              output: snap.finalMessageContent || '',
              error: snap.error || null,
            }),
          }).catch(() => {});
          cronExecutionMap.current.delete(sessionId);
        }
      }
    };
    window.addEventListener('stream-session-event', handler);
    return () => window.removeEventListener('stream-session-event', handler);
  }, []);

  return { activeStreamingSessions, pendingApprovalSessionIds };
}
