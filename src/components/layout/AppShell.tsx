"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { usePathname } from "next/navigation";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NavRail } from "./NavRail";
import { ChatListPanel } from "./ChatListPanel";
import { PanelContext } from "@/hooks/usePanel";

import { ErrorBoundary } from "./ErrorBoundary";
import { WindowControls } from "./WindowControls";

import { useCronScheduler } from "@/hooks/useCronScheduler";
import { useTranslation } from "@/hooks/useTranslation";
import { showToast } from "@/hooks/useToast";
import { Toaster } from '@/components/ui/toast';
import { UpdateNotification } from '@/components/ui/UpdateNotification';
import { useCronHandler } from "./use-cron-handler";
import { useSessionNotifications } from "@/hooks/useSessionNotifications";
import { SessionNotification } from "./SessionNotification";
import { AntdProvider } from './AntdProvider';

import type { CronTask } from '@zerone-agent/open-agent-sdk';

const getPreviewOpenKey = (sid: string) => `yione:preview-open:${sid}`;
const getPreviewFileKey = (sid: string) => `yione:preview-file:${sid}`;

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

  useEffect(() => {
    fetch("/api/settings/app")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const val = data?.settings?.chatlist_open;
        if (val !== undefined && val !== "") {
          setChatListOpenRaw(val === "true");
        }
      })
      .catch(() => {});
  }, []);

  const isSpecificChatPage = pathname.startsWith("/chat/") && pathname !== "/chat";
  const chatListOpen = chatListOpenRaw && isSpecificChatPage;

  const setChatListOpen = useCallback((open: boolean) => {
    setChatListOpenRaw(open);
    localStorage.setItem("yione:chatlist-open", String(open));
    fetch("/api/settings/app", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { chatlist_open: String(open) } }),
    }).catch(() => {});
  }, []);

  const [fileTreeOpen, setFileTreeOpenRaw] = useState(() => {
    if (typeof window === 'undefined') return false;
    const saved = localStorage.getItem('yione:file-tree-open');
    return saved !== null ? saved === 'true' : false;
  });
  const setFileTreeOpen = useCallback((open: boolean) => {
    setFileTreeOpenRaw(open);
    localStorage.setItem('yione:file-tree-open', String(open));
  }, []);
  const [previewOpen, setPreviewOpenRaw] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [workspaceMemoryOpen, setWorkspaceMemoryOpen] = useState(false);
  const [maxPreviewWidth, setMaxPreviewWidth] = useState(800);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null | undefined>(undefined);

  // Cleanup old global preview key
  useEffect(() => {
    if (typeof window !== 'undefined') {
      localStorage.removeItem('yione:preview-file');
    }
  }, []);

  // Render-time state adjustment: reset agent filter when route changes
  const [prevPathname, setPrevPathname] = useState(pathname);
  if (pathname !== prevPathname) {
    setPrevPathname(pathname);
    if (pathname === '/chat') {
      const params = new URLSearchParams(window.location.search);
      const agentParam = params.get('agent');
      setSelectedAgentId(agentParam || undefined);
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

  const { activeStreamingSessions, pendingApprovalSessionIds, completedSessions, markSessionRead } = useCronHandler(sessionId);
  const { currentNotification, handleNavigate: handleNotificationNavigate } = useSessionNotifications(sessionId);
  const { t } = useTranslation();

  const effectiveStreamingSessionId = streamingSessionId && activeStreamingSessions.has(streamingSessionId)
    ? streamingSessionId
    : '';

  // Cron fire events now arrive via SSE from the server-side CronService.
  // Execution (session creation, message stream) is handled entirely server-side.
  // The frontend only shows a notification.
  const handleCronFire = useCallback(async (task: CronTask) => {
    console.log("[cron] SSE notification: task fired", task.id);

    const taskLabel = (task as { name?: string }).name || task.prompt?.slice(0, 40) || task.id;
    showToast({
      type: 'info',
      message: t('cron.fired', { name: taskLabel }),
    });
  }, [t]);

  useCronScheduler(handleCronFire);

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

  useEffect(() => {
    if (activeStreamingSessions.size === 0) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [activeStreamingSessions]);

  const setPreviewOpen = useCallback((open: boolean) => {
    setPreviewOpenRaw(open);
    if (sessionId) {
      localStorage.setItem(getPreviewOpenKey(sessionId), String(open));
    }
  }, [sessionId]);

  const [previewFile, setPreviewFileRaw] = useState<string | null>(null);

  const setPreviewFile = useCallback((path: string | null) => {
    setPreviewFileRaw(path);
    if (path) {
      if (sessionId) {
        localStorage.setItem(getPreviewFileKey(sessionId), path);
      }
      setPreviewOpen(true);
    } else {
      if (sessionId) {
        localStorage.removeItem(getPreviewFileKey(sessionId));
      }
      setPreviewOpen(false);
    }
  }, [sessionId, setPreviewOpen]);

  const [prevSessionId, setPrevSessionId] = useState(sessionId);
  if (sessionId !== prevSessionId) {
    setPrevSessionId(sessionId);
    if (typeof window !== 'undefined') {
      if (!sessionId) {
        setPreviewOpenRaw(false);
        setPreviewFileRaw(null);
      } else {
        const openKey = getPreviewOpenKey(sessionId);
        const fileKey = getPreviewFileKey(sessionId);
        setPreviewOpenRaw(localStorage.getItem(openKey) === 'true');
        setPreviewFileRaw(localStorage.getItem(fileKey));
      }
    }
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
            fetch("/api/settings/app", {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ settings: { chatlist_open: "false" } }),
            }).catch(() => {});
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

  const resolveBaseDir = useCallback(
    (filePath: string): string | undefined => {
      const normalize = (p: string) => p.replace(/\\/g, '/');
      const normalizedPath = normalize(filePath);
      const dirs = [
        workingDirectory,
        workspaceDirectory,
        ...extraDirectories,
      ].filter(Boolean);
      for (const dir of dirs) {
        const normalizedDir = normalize(dir);
        if (normalizedPath.startsWith(normalizedDir + '/') || normalizedPath === normalizedDir) {
          return dir;
        }
      }
      return undefined;
    },
    [workingDirectory, workspaceDirectory, extraDirectories]
  );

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
      streamingSessionId: effectiveStreamingSessionId,
      setStreamingSessionId,
      pendingApprovalSessionId,
      setPendingApprovalSessionId,
      activeStreamingSessions,
      pendingApprovalSessionIds,
      completedSessions,
      markSessionRead,
      previewFile,
      setPreviewFile,
      isUserBound,
      setIsUserBound,
      maxPreviewWidth,
      setMaxPreviewWidth,
      workspaceMemoryOpen,
      setWorkspaceMemoryOpen,
      resolveBaseDir,
    }),
    [chatListOpen, setChatListOpen, fileTreeOpen, setFileTreeOpen, previewOpen, setPreviewOpen, terminalOpen, workingDirectory, workspaceDirectory, extraDirectories, sessionId, sessionTitle, effectiveStreamingSessionId, pendingApprovalSessionId, activeStreamingSessions, pendingApprovalSessionIds, completedSessions, markSessionRead, previewFile, setPreviewFile, isUserBound, maxPreviewWidth, workspaceMemoryOpen, resolveBaseDir]
  );

  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const SENTINEL = useRef("\0__pre_hover__\0");
  const preHoverAgentRef = useRef<string | null | undefined>(undefined);

  return (
    <AntdProvider>
    <PanelContext.Provider value={panelContextValue}>
      <TooltipProvider delayDuration={300}>
          <div className="flex h-screen overflow-hidden">
            <div className="relative flex h-full">
              <NavRail
                forceCollapsed={navRailForceCollapsed}
                onForceCollapsedChange={setNavRailForceCollapsed}
                onHoverChatList={(agentId?: string | null) => {
                  if (!chatListOpenRaw && hoverShowAgentList) {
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
                  onSessionSelected={() => {
                    preHoverAgentRef.current = undefined;
                    if (hoverTimerRef.current) {
                      clearTimeout(hoverTimerRef.current);
                      hoverTimerRef.current = null;
                    }
                    setChatListHoverOpen(false);
                  }}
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
            <div className="flex min-w-[320px] flex-1 flex-col overflow-hidden">
              {!isSpecificChatPage && (
                <div
                  className="flex h-11 shrink-0 items-center justify-end px-2"
                  style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
                >
                  <WindowControls />
                </div>
              )}
              <div className="flex flex-1 min-h-0 overflow-hidden">
                <main className="relative flex-1 overflow-hidden">
                  <ErrorBoundary>{children}</ErrorBoundary>
                </main>
              </div>
            </div>
          </div>
          <Toaster />
          <UpdateNotification />
          <SessionNotification
            notification={currentNotification}
            onNavigate={handleNotificationNavigate}
            onDismissed={() => {}}
          />

        </TooltipProvider>
    </PanelContext.Provider>
    </AntdProvider>
  );
}
