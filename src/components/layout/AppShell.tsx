"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { usePathname } from "next/navigation";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NavRail } from "./NavRail";
import { ChatListPanel } from "./ChatListPanel";
import { PanelContext, type PreviewViewMode } from "@/hooks/usePanel";
import { SplitContext } from "@/hooks/useSplit";
import { SplitChatContainer } from "./SplitChatContainer";
import { ErrorBoundary } from "./ErrorBoundary";

import { useCronScheduler } from "@/hooks/useCronScheduler";
import { showToast } from "@/hooks/useToast";
import { initializeRegistry, syncNow, onAgentsChanged } from "@/lib/agent-registry";
import { Toaster } from '@/components/ui/toast';
import { UpdateNotification } from '@/components/ui/UpdateNotification';
import { useCronHandler } from "./use-cron-handler";
import { useSplitSessions } from "@/hooks/useSplitSessions";
import type { CronTask } from '@zerone-agent/open-agent-sdk';

const RENDERED_EXTENSIONS = new Set([".md", ".mdx", ".html", ".htm"]);

function defaultViewMode(filePath: string): PreviewViewMode {
  const dot = filePath.lastIndexOf(".");
  const ext = dot >= 0 ? filePath.slice(dot).toLowerCase() : "";
  return RENDERED_EXTENSIONS.has(ext) ? "rendered" : "source";
}

const XL_BREAKPOINT = 1320;
const LG_BREAKPOINT = 1082;

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  const [chatListOpenRaw, setChatListOpenRaw] = useState(() => {
    if (typeof window === "undefined") return false;
    const saved = localStorage.getItem("yione:chatlist-open");
    return saved !== null ? saved === "true" : true;
  });
  const [chatListHoverOpen, setChatListHoverOpen] = useState(false);

const isChatRoute = pathname.startsWith("/chat/") || pathname === "/chat";
  const isSpecificChatPage = pathname.startsWith("/chat/") && pathname !== "/chat";
  const chatListOpen = chatListOpenRaw && isSpecificChatPage;

  const setChatListOpen = useCallback((open: boolean) => {
    setChatListOpenRaw(open);
    localStorage.setItem("yione:chatlist-open", String(open));
  }, []);

  const [fileTreeOpen, setFileTreeOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [maxPreviewWidth, setMaxPreviewWidth] = useState(800);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null | undefined>(undefined);

  // Render-time state adjustment: reset agent filter when route changes
  const [prevPathname, setPrevPathname] = useState(pathname);
  if (pathname !== prevPathname) {
    setPrevPathname(pathname);
    if (pathname === '/chat') {
      const params = new URLSearchParams(window.location.search);
      setSelectedAgentId(params.get('agent') || 'general');
    } else if (!pathname.startsWith('/chat/')) {
      setSelectedAgentId(undefined);
    }
  }

  // Async: fetch agent_id from session API for /chat/:id routes
  useEffect(() => {
    if (pathname.startsWith('/chat/') && pathname !== '/chat') {
      const sessionId = pathname.split('/chat/')[1]?.split('/')[0];
      if (!sessionId) return;
      fetch(`/api/chat/sessions/${sessionId}`)
        .then(res => res.ok ? res.json() : null)
        .then(data => {
          if (!data) return;
          const aid = data.session?.agent_id;
          setSelectedAgentId(!aid || aid === 'general' ? 'general' : aid);
        })
        .catch(() => { });
    }
  }, [pathname]);

  const [workingDirectory, setWorkingDirectory] = useState("");
  const [workspaceDirectory, setWorkspaceDirectory] = useState("");
  const [extraDirectories, setExtraDirectories] = useState<string[]>([]);
  const [sessionId, setSessionId] = useState("");
  const [sessionTitle, setSessionTitle] = useState("");
  const [streamingSessionId, setStreamingSessionId] = useState("");
  const [pendingApprovalSessionId, setPendingApprovalSessionId] = useState("");
  const [isUserBound, setIsUserBound] = useState(false);

  const { activeStreamingSessions, pendingApprovalSessionIds } = useCronHandler(streamingSessionId);


  // Cron fire events now arrive via SSE from the server-side CronService.
  // Execution (session creation, message stream) is handled entirely server-side.
  // The frontend only shows a notification.
  const handleCronFire = useCallback(async (task: CronTask) => {
    console.log("[cron] SSE notification: task fired", task.id);

    showToast({
      type: 'info',
      message: `定时任务已触发: ${task.id}`,
    });
  }, []);

  useCronScheduler(handleCronFire);

  // Auto-activate general agent after login if not already activated
  useEffect(() => {
    const autoActivateGeneral = async () => {
      try {
        const statesRes = await fetch('/api/agents/states');
        if (!statesRes.ok) return;
        const data = await statesRes.json();
        const states = data.states as Record<string, boolean>;
        if (!states['general']) {
          await fetch('/api/agents/general/activate', { method: 'POST' });
        }
      } catch {
        // ignore
      }
    };
    autoActivateGeneral();
  }, []);

  // Initialize agent registry and set up visibility-based sync
  useEffect(() => {
    initializeRegistry().catch((err) => {
      console.warn('[agent-registry] Init failed:', err);
    });

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncNow().catch(() => { /* silent — periodic sync will retry */ });
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleVisibility);
    };
  }, []);

  // Notify user when agent configs are updated
  useEffect(() => {
    const unsubscribe = onAgentsChanged((changedIds) => {
      if (changedIds.length > 0) {
        showToast({ type: 'info', message: `智能体配置已更新 (${changedIds.length} 个)` });
      }
    });
    return unsubscribe;
  }, []);

  // Listen for global stream events from stream-session-manager
  useEffect(() => {
    const handler = (e: Event) => {
      const agentId = (e as CustomEvent).detail?.agentId;
      if (agentId) {
        setSelectedAgentId(agentId);
      }
    };
    window.addEventListener('session-created', handler);
    return () => window.removeEventListener('session-created', handler);
  }, [selectedAgentId]);

  const { isSplitActive, splitContextValue } = useSplitSessions(sessionId, sessionTitle, workingDirectory);

  useEffect(() => {
    if (activeStreamingSessions.size === 0) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [activeStreamingSessions]);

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

  // Reset preview when navigating between pages/sessions
  const [previewPathname, setPreviewPathname] = useState(pathname);
  if (pathname !== previewPathname) {
    setPreviewPathname(pathname);
    setPreviewFileRaw(null);
    setPreviewOpen(false);
  }

  const [navRailForceCollapsed, setNavRailForceCollapsed] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.innerWidth < LG_BREAKPOINT;
  });

  useEffect(() => {
    const xlMql = window.matchMedia(`(min-width: ${XL_BREAKPOINT}px)`);
    const xlHandler = (e: MediaQueryListEvent) => {
      if (!e.matches) {
        setChatListOpenRaw(false);
        localStorage.setItem("yione:chatlist-open", "false");
      }
    };

    const lgMql = window.matchMedia(`(min-width: ${LG_BREAKPOINT}px)`);
    const lgHandler = (e: MediaQueryListEvent) => {
      if (!e.matches) {
        setNavRailForceCollapsed(true);
      } else {
        setNavRailForceCollapsed(false);
      }
    };

    xlMql.addEventListener("change", xlHandler);
    lgMql.addEventListener("change", lgHandler);
    return () => {
      xlMql.removeEventListener("change", xlHandler);
      lgMql.removeEventListener("change", lgHandler);
    };
  }, []);

  const [skipPermissionsActive, setSkipPermissionsActive] = useState(false);
  const [hoverShowAgentList, setHoverShowAgentList] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const doFetch = async () => {
      try {
        const res = await fetch("/api/settings/app");
        if (res.ok && !cancelled) {
          const data = await res.json();
          setSkipPermissionsActive(data.settings?.dangerously_skip_permissions === "true");
          setHoverShowAgentList(data.settings?.hover_show_agent_list === "true");
        }
      } catch { /* ignore */ }
    };
    doFetch();
    const handleVisibility = () => {
      if (document.visibilityState === "visible") doFetch();
    };
    const handleSettingsChanged = () => doFetch();
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("focus", doFetch);
    window.addEventListener("app-settings-changed", handleSettingsChanged);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("focus", doFetch);
      window.removeEventListener("app-settings-changed", handleSettingsChanged);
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
      workspaceDirectory,
      setWorkspaceDirectory,
      extraDirectories,
      setExtraDirectories,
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
      isUserBound,
      setIsUserBound,
      maxPreviewWidth,
      setMaxPreviewWidth,
    }),
    [chatListOpen, setChatListOpen, fileTreeOpen, previewOpen, terminalOpen, workingDirectory, workspaceDirectory, extraDirectories, sessionId, sessionTitle, streamingSessionId, pendingApprovalSessionId, activeStreamingSessions, pendingApprovalSessionIds, previewFile, setPreviewFile, previewViewMode, isUserBound, maxPreviewWidth]
  );

  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const SENTINEL = useRef("\0__pre_hover__\0");
  const preHoverAgentRef = useRef<string | null | undefined>(undefined);

  return (
    <PanelContext.Provider value={panelContextValue}>
      <SplitContext.Provider value={splitContextValue}>
        <TooltipProvider delayDuration={300}>
          <div className="flex h-screen overflow-hidden">
            <div className="relative flex h-full">
              <NavRail
                forceCollapsed={navRailForceCollapsed}
                onForceCollapsedChange={setNavRailForceCollapsed}
                onHoverChatList={(agentId?: string | null) => {
                  if (!chatListOpen && isChatRoute && hoverShowAgentList) {
                    if (hoverTimerRef.current) {
                      clearTimeout(hoverTimerRef.current);
                      hoverTimerRef.current = null;
                    }
                    if (preHoverAgentRef.current === undefined) {
                      preHoverAgentRef.current = selectedAgentId ?? SENTINEL.current;
                    }
                    if (agentId !== undefined) setSelectedAgentId(agentId);
                    setChatListHoverOpen(true);
                  }
                }}
                onLeaveChatList={() => {
                  hoverTimerRef.current = setTimeout(() => {
                    setChatListHoverOpen(false);
                    const saved = preHoverAgentRef.current;
                    preHoverAgentRef.current = undefined;
                    if (saved !== undefined) {
                      setSelectedAgentId(saved === SENTINEL.current ? undefined : saved);
                    }
                  }, 200);
                }}
                skipPermissionsActive={skipPermissionsActive}
                selectedAgentId={selectedAgentId}
                onSelectAgent={(agentId: string | null) => {
                  setSelectedAgentId(agentId);
                  preHoverAgentRef.current = undefined;
                  if (hoverTimerRef.current) {
                    clearTimeout(hoverTimerRef.current);
                    hoverTimerRef.current = null;
                  }
                  setChatListHoverOpen(false);
                }}
                hoverShowAgentList={hoverShowAgentList}
              />
              <ErrorBoundary>
                <ChatListPanel
                  open={chatListOpen || chatListHoverOpen}
                  isFloating={!chatListOpen && chatListHoverOpen}
                  onHoverLeave={() => {
                    setChatListHoverOpen(false);
                    const saved = preHoverAgentRef.current;
                    preHoverAgentRef.current = undefined;
                    if (saved !== undefined) {
                      setSelectedAgentId(saved === SENTINEL.current ? undefined : saved);
                    }
                  }}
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
            <div className="flex min-w-[480px] flex-1 flex-col overflow-hidden">
              {!isSpecificChatPage && (
                <div className="h-9 shrink-0" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties} />
              )}
              <div className="flex flex-1 min-h-0 overflow-hidden">
                <main className="relative flex-1 overflow-hidden">
                  {isSplitActive ? (
                    <SplitChatContainer />
                  ) : (
                    <ErrorBoundary>{children}</ErrorBoundary>
                  )}
                </main>
              </div>
            </div>
          </div>
          <Toaster />
          <UpdateNotification />

        </TooltipProvider>
      </SplitContext.Provider>
    </PanelContext.Provider>
  );
}
