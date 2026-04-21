"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NavRail } from "./NavRail";
import { ChatListPanel } from "./ChatListPanel";
import { ResizeHandle } from "./ResizeHandle";
import { UnifiedTopBar } from "./UnifiedTopBar";
import { PanelZone } from "./PanelZone";
import { CronPanel } from "@/components/cron/CronPanel";
import { PanelContext, type PreviewViewMode } from "@/hooks/usePanel";
import { SplitContext, type SplitSession } from "@/hooks/useSplit";
import { SplitChatContainer } from "./SplitChatContainer";
import { ErrorBoundary } from "./ErrorBoundary";
import { getActiveSessionIds, getSnapshot, startStream } from "@/lib/stream-session-manager";
import { cronToHuman } from "@/lib/cron-human";
import { useCronScheduler } from "@/hooks/useCronScheduler";
import { showToast } from "@/hooks/useToast";
import { Toaster } from '@/components/ui/toast';
import { UpdateNotification } from '@/components/ui/UpdateNotification';
import type { CronTask } from "@/types";

const SPLIT_SESSIONS_KEY = "yione:split-sessions";
const SPLIT_ACTIVE_COLUMN_KEY = "yione:split-active-column";

function loadSplitSessions(): SplitSession[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(SPLIT_SESSIONS_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // ignore
  }
  return [];
}

function saveSplitSessions(sessions: SplitSession[]) {
  if (sessions.length >= 2) {
    localStorage.setItem(SPLIT_SESSIONS_KEY, JSON.stringify(sessions));
  } else {
    localStorage.removeItem(SPLIT_SESSIONS_KEY);
    localStorage.removeItem(SPLIT_ACTIVE_COLUMN_KEY);
  }
}

function loadActiveColumn(): string {
  if (typeof window === "undefined") return "";
  return localStorage.getItem(SPLIT_ACTIVE_COLUMN_KEY) || "";
}

const EMPTY_SET = new Set<string>();
const CHATLIST_MIN = 180;
const CHATLIST_MAX = 400;

/** Extensions that default to "rendered" view mode */
const RENDERED_EXTENSIONS = new Set([".md", ".mdx", ".html", ".htm"]);

function defaultViewMode(filePath: string): PreviewViewMode {
  const dot = filePath.lastIndexOf(".");
  const ext = dot >= 0 ? filePath.slice(dot).toLowerCase() : "";
  return RENDERED_EXTENSIONS.has(ext) ? "rendered" : "source";
}

const LG_BREAKPOINT = 1024;

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();

  const CHATLIST_OPEN_KEY = "yione:chatlist-open";
  const [chatListOpenRaw, setChatListOpenRaw] = useState(false);
  const [chatListHoverOpen, setChatListHoverOpen] = useState(false);
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const saved = localStorage.getItem(CHATLIST_OPEN_KEY);
    if (saved !== null) {
      setChatListOpenRaw(saved === "true");
    } else {
      setChatListOpenRaw(window.matchMedia(`(min-width: ${LG_BREAKPOINT}px)`).matches);
    }
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Panel width state with localStorage persistence
  const [chatListWidth, setChatListWidth] = useState(240);

  // Restore persisted width after hydration
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const saved = localStorage.getItem("yione_chatlist_width");
    if (saved) setChatListWidth(parseInt(saved));
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  const handleChatListResize = useCallback((delta: number) => {
    setChatListWidth((w) => Math.min(CHATLIST_MAX, Math.max(CHATLIST_MIN, w + delta)));
  }, []);
  const handleChatListResizeEnd = useCallback(() => {
    setChatListWidth((w) => {
      localStorage.setItem("yione_chatlist_width", String(w));
      return w;
    });
  }, []);

  // Panel state — chatListOpen is derived: raw state gated by route
  const isChatRoute = pathname.startsWith("/chat/") || pathname === "/chat";
  const isSpecificChatPage = pathname.startsWith("/chat/") && pathname !== "/chat";
  const chatListOpen = chatListOpenRaw && isSpecificChatPage;

  const setChatListOpen = useCallback((open: boolean) => {
    setChatListOpenRaw(open);
    localStorage.setItem("yione:chatlist-open", String(open));
  }, []);

  // --- New independent panel states ---
  const [fileTreeOpen, setFileTreeOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [cronPanelOpen, setCronPanelOpen] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null | undefined>(undefined);

  // --- Session state ---
  const [workingDirectory, setWorkingDirectory] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [sessionTitle, setSessionTitle] = useState("");
  const [streamingSessionId, setStreamingSessionId] = useState("");
  const [pendingApprovalSessionId, setPendingApprovalSessionId] = useState("");

  // --- Multi-session stream tracking (driven by stream-session-manager) ---
  const [activeStreamingSessions, setActiveStreamingSessions] = useState<Set<string>>(EMPTY_SET);
  const [pendingApprovalSessionIds, setPendingApprovalSessionIds] = useState<Set<string>>(EMPTY_SET);

  // Survives HMR: maps sessionId → executionId for cron execution completion tracking
  const cronExecutionMap = useRef<Map<string, string>>(new Map());
  // Keep a ref to activeStreamingSessions so handleCronFire can read fresh value without recreating
  const activeStreamingSessionsRef = useRef<Set<string>>(EMPTY_SET);

  const handleCronFire = useCallback(async (task: CronTask) => {
    console.log("[cron] fired task", task.id, task.prompt);

    try {
      const model = localStorage.getItem("yione:last-model") || "sonnet";
      const providerId = localStorage.getItem("yione:last-provider-id") || "";
      const workingDir = localStorage.getItem("yione:last-working-directory") || "/";

      // Create a hidden session (not visible in chat list)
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

      // Create execution record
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

      // Track sessionId → executionId in ref (survives HMR)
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
      showToast({
        type: 'info',
        message: `定时任务已触发: ${cronToHuman(task.cron)} - ${truncatedPrompt}`,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[cron] failed to execute fired task", error);
      showToast({
        type: 'error',
        message: `定时任务触发失败: ${message}`,
      });
    }
  }, [streamingSessionId]);

  useCronScheduler(handleCronFire);

  // Listen for global stream events from stream-session-manager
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

      // Check cron execution completions (survives HMR via ref)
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

  // --- Split-screen state ---
  const [splitSessions, setSplitSessions] = useState<SplitSession[]>(() => loadSplitSessions());
  const [activeColumnId, setActiveColumnIdRaw] = useState<string>(() => loadActiveColumn());
  const isSplitActive = splitSessions.length >= 2;
  const isChatDetailRoute = pathname.startsWith("/chat/") || isSplitActive;

  // Persist split sessions to localStorage
  useEffect(() => {
    saveSplitSessions(splitSessions);
    if (activeColumnId) {
      localStorage.setItem(SPLIT_ACTIVE_COLUMN_KEY, activeColumnId);
    }
  }, [splitSessions, activeColumnId]);

  // URL sync: when activeColumn changes, update router
  useEffect(() => {
    if (isSplitActive && activeColumnId) {
      const target = `/chat/${activeColumnId}`;
      if (pathname !== target) {
        router.replace(target);
      }
    }
  }, [isSplitActive, activeColumnId, pathname, router]);

  const setActiveColumn = useCallback((sessionId: string) => {
    setActiveColumnIdRaw(sessionId);
  }, []);

  const addToSplit = useCallback((session: SplitSession) => {
    setSplitSessions((prev) => {
      if (prev.some((s) => s.sessionId === session.sessionId)) return prev;

      if (prev.length < 2) {
        const currentSessionId = sessionId;
        if (currentSessionId && currentSessionId !== session.sessionId) {
          const currentSession: SplitSession = {
            sessionId: currentSessionId,
            title: sessionTitle || "New Conversation",
            workingDirectory: workingDirectory || "",
            projectName: "",
            mode: "code",
          };
          const hasCurrentAlready = prev.some((s) => s.sessionId === currentSessionId);
          const next = hasCurrentAlready ? [...prev, session] : [...prev, currentSession, session];
          setActiveColumnIdRaw(session.sessionId);
          return next;
        }
      }

      const next = [...prev, session];
      setActiveColumnIdRaw(session.sessionId);
      return next;
    });
  }, [sessionId, sessionTitle, workingDirectory]);

  const pendingNavigateRef = useRef<string | null>(null);

  const removeFromSplit = useCallback((removeId: string) => {
    setSplitSessions((prev) => {
      const next = prev.filter((s) => s.sessionId !== removeId);
      if (next.length <= 1) {
        if (next.length === 1) {
          pendingNavigateRef.current = next[0].sessionId;
        }
        return [];
      }
      setActiveColumnIdRaw((currentActive) =>
        currentActive === removeId ? next[0].sessionId : currentActive
      );
      return next;
    });
  }, []);

  useEffect(() => {
    if (pendingNavigateRef.current) {
      const target = pendingNavigateRef.current;
      pendingNavigateRef.current = null;
      router.replace(`/chat/${target}`);
    }
  }, [splitSessions, router]);

  const exitSplit = useCallback(() => {
    const firstSession = splitSessions[0];
    setSplitSessions([]);
    setActiveColumnIdRaw("");
    if (firstSession) {
      router.replace(`/chat/${firstSession.sessionId}`);
    }
  }, [splitSessions, router]);

  const isInSplit = useCallback((sid: string) => {
    return splitSessions.some((s) => s.sessionId === sid);
  }, [splitSessions]);

  useEffect(() => {
    const handler = () => {
      setSplitSessions((prev) => prev);
    };
    window.addEventListener("session-deleted", handler);
    return () => window.removeEventListener("session-deleted", handler);
  }, []);

  useEffect(() => {
    if (isSplitActive && !pathname.startsWith("/chat")) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSplitSessions([]);
      setActiveColumnIdRaw("");
    }
  }, [pathname, isSplitActive]);

  const splitContextValue = useMemo(
    () => ({
      splitSessions,
      activeColumnId,
      isSplitActive,
      addToSplit,
      removeFromSplit,
      setActiveColumn,
      exitSplit,
      isInSplit,
    }),
    [splitSessions, activeColumnId, isSplitActive, addToSplit, removeFromSplit, setActiveColumn, exitSplit, isInSplit]
  );

  // Warn before closing window/tab while any session is streaming
  useEffect(() => {
    if (activeStreamingSessions.size === 0) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [activeStreamingSessions]);

  // --- Doc Preview state ---
  const [previewFile, setPreviewFileRaw] = useState<string | null>(null);
  const [previewViewMode, setPreviewViewMode] = useState<PreviewViewMode>("source");

  const setPreviewFile = useCallback((path: string | null) => {
    setPreviewFileRaw(path);
    if (path) {
      setPreviewViewMode(defaultViewMode(path));
      setPreviewOpen(true);
    } else {
      setPreviewOpen(false);
    }
  }, []);

  // Reset doc preview and panels when navigating between pages/sessions
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    setPreviewFileRaw(null);
    setPreviewOpen(false);
  }, [pathname]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Keep chat list state in sync when resizing across the breakpoint
  useEffect(() => {
    const mql = window.matchMedia(`(min-width: ${LG_BREAKPOINT}px)`);
    const handler = (e: MediaQueryListEvent) => {
      setChatListOpenRaw(e.matches);
      localStorage.setItem("yione:chatlist-open", String(e.matches));
    };
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, []);


  // --- Skip-permissions indicator ---
  const [skipPermissionsActive, setSkipPermissionsActive] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const doFetch = async () => {
      try {
        const res = await fetch("/api/settings/app");
        if (res.ok && !cancelled) {
          const data = await res.json();
          setSkipPermissionsActive(data.settings?.dangerously_skip_permissions === "true");
        }
      } catch { /* ignore */ }
    };
    doFetch();
    const handleVisibility = () => {
      if (document.visibilityState === "visible") doFetch();
    };
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("focus", doFetch);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("focus", doFetch);
    };
  }, []);

  const panelContextValue = useMemo(
    () => ({
      chatListOpen,
      setChatListOpen,
      fileTreeOpen,
      setFileTreeOpen,
      previewOpen,
      setPreviewOpen,
      terminalOpen,
      setTerminalOpen,
      workingDirectory,
      setWorkingDirectory,
      sessionId,
      setSessionId,
      sessionTitle,
      setSessionTitle,
      streamingSessionId,
      setStreamingSessionId,
      pendingApprovalSessionId,
      setPendingApprovalSessionId,
      activeStreamingSessions,
      pendingApprovalSessionIds,
      previewFile,
      setPreviewFile,
      previewViewMode,
      setPreviewViewMode,
    }),
    [chatListOpen, setChatListOpen, fileTreeOpen, previewOpen, terminalOpen, workingDirectory, sessionId, sessionTitle, streamingSessionId, pendingApprovalSessionId, activeStreamingSessions, pendingApprovalSessionIds, previewFile, setPreviewFile, previewViewMode]
  );

  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  return (
    <PanelContext.Provider value={panelContextValue}>
      <SplitContext.Provider value={splitContextValue}>
        <TooltipProvider delayDuration={300}>
          <div className="flex h-screen overflow-hidden">
            <div className="relative flex h-full">
              <NavRail
                onHoverChatList={() => {
                  if (!chatListOpen && isChatRoute) setChatListHoverOpen(true);
                }}
                onLeaveChatList={() => {
                  hoverTimerRef.current = setTimeout(() => setChatListHoverOpen(false), 200);
                }}
                onToggleCronPanel={() => setCronPanelOpen((prev) => !prev)}
                skipPermissionsActive={skipPermissionsActive}
                selectedAgentId={selectedAgentId}
                onSelectAgent={setSelectedAgentId}
              />
              <ErrorBoundary>
                <ChatListPanel
                  open={chatListOpen || chatListHoverOpen}
                  isFloating={!chatListOpen && chatListHoverOpen}
                  width={chatListWidth}
                  onSessionSelected={() => setChatListHoverOpen(false)}
                  onHoverLeave={() => setChatListHoverOpen(false)}
                  onHoverEnter={() => {
                    if (hoverTimerRef.current) {
                      clearTimeout(hoverTimerRef.current);
                      hoverTimerRef.current = null;
                    }
                  }}
                  agentFilter={selectedAgentId}
                />
              </ErrorBoundary>
            </div>
            {chatListOpen && (
              <ResizeHandle side="left" onResize={handleChatListResize} onResizeEnd={handleChatListResizeEnd} />
            )}
            <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
              <UnifiedTopBar />
              <div className="flex flex-1 min-h-0 overflow-hidden">
                <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
                  <main className="relative flex-1 overflow-hidden">
                    {isSplitActive ? (
                      <SplitChatContainer />
                    ) : (
                      <ErrorBoundary>{children}</ErrorBoundary>
                    )}
                  </main>
                </div>
                {isChatDetailRoute && <PanelZone />}
              </div>
            </div>
          </div>
          <Toaster />
          <UpdateNotification />
          <CronPanel open={cronPanelOpen} onOpenChange={setCronPanelOpen} />

        </TooltipProvider>
      </SplitContext.Provider>
    </PanelContext.Provider>
  );
}
