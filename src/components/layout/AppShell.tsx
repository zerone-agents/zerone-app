"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { usePathname } from "next/navigation";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { NavRail } from "./NavRail";
import { PanelContext, StreamingContext } from "@/hooks/usePanel";
import { SidebarSimple, NotePencil } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ErrorBoundary } from "./ErrorBoundary";
import { WindowControls } from "./WindowControls";

import { Toaster } from '@/components/ui/toast';
import { useCronHandler } from "./use-cron-handler";
import { useSessionNotifications } from "@/hooks/useSessionNotifications";
import { SessionNotification } from "./SessionNotification";
import { ShutdownConfirmDialog } from "./ShutdownConfirmDialog";
import { AntdProvider } from './AntdProvider';
import { useTranslation } from "@/hooks/useTranslation";
import { GlobalSessionSearch } from "@/components/search/GlobalSessionSearch";
import { navigateToNewChat } from "@/lib/new-chat-navigation";
import { LAST_ACTIVE_SESSION_KEY } from '@/lib/navigation-state';
import { persistNavigationSettings } from '@/lib/navigation-state-client';
import { useRightWorkspace } from '@/hooks/useRightWorkspace';
import { useWorkspaceNavigationGuard } from '@/hooks/useWorkspaceNavigationGuard';
import { AppRouterProvider, useWorkspaceRouter } from '@/hooks/useAppRouter';
import { useAutoApproveWarning } from '@/hooks/useAutoApproveWarning';

function SessionNotificationBridge({
  activeSessionId,
  onSessionRead,
}: {
  activeSessionId: string;
  onSessionRead: (sessionId: string) => void;
}) {
  const { currentNotification, handleNavigate } = useSessionNotifications(activeSessionId, onSessionRead);
  return (
    <SessionNotification
      notification={currentNotification}
      onNavigate={handleNavigate}
      onDismissed={() => {}}
    />
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { t } = useTranslation();
  const autoApproveEnabled = useAutoApproveWarning();
  const [sessionId, setSessionId] = useState("");
  const rightWorkspace = useRightWorkspace(sessionId);
  const { toggleWorkspace, confirmNavigation } = rightWorkspace;
  const router = useWorkspaceRouter(confirmNavigation);
  useWorkspaceNavigationGuard(confirmNavigation);

  useEffect(() => {
    const match = pathname.match(/^\/chat\/([^/]+)$/);
    if (!match) return;
    void persistNavigationSettings({ [LAST_ACTIVE_SESSION_KEY]: decodeURIComponent(match[1]) })
      .catch(() => {});
  }, [pathname]);

  const [platform] = useState(() => {
    if (typeof window === 'undefined') return '';
    return (window as unknown as { electronAPI?: { versions?: { platform?: string } } }).electronAPI?.versions?.platform || '';
  });
  const isMac = platform === 'darwin';

  const SIDEBAR_WIDTH = 240;

  const [chatListOpenRaw, setChatListOpenRaw] = useState(() => {
    if (typeof window === "undefined") return false;
    const saved = localStorage.getItem("zerone:chatlist-open");
    return saved !== null ? saved === "true" : true;
  });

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
  const chatListOpen = chatListOpenRaw;

  const setChatListOpen = useCallback((open: boolean) => {
    setChatListOpenRaw(open);
    localStorage.setItem("zerone:chatlist-open", String(open));
    fetch("/api/settings/app", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { chatlist_open: String(open) } }),
    }).catch(() => {});
  }, []);

  const [sidebarOverlayLocked, setSidebarOverlayLocked] = useState(false);
  const [sidebarOverlayVisible, setSidebarOverlayVisible] = useState(false);
  const [sidebarOverlayFading, setSidebarOverlayFading] = useState(false);

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      const key = event.key.toLocaleLowerCase();

      if (key === 'b') {
        event.preventDefault();
        setChatListOpen(!chatListOpen);
        setSidebarOverlayVisible(false);
        setSidebarOverlayLocked(false);
        return;
      }

      if (key === 'n' && pathname !== '/preview') {
        event.preventDefault();
        navigateToNewChat(router);
        return;
      }

      if (key === 't' && isSpecificChatPage) {
        event.preventDefault();
        toggleWorkspace();
      }
    };

    window.addEventListener('keydown', handleShortcut, true);
    return () => window.removeEventListener('keydown', handleShortcut, true);
  }, [chatListOpen, isSpecificChatPage, pathname, router, setChatListOpen, toggleWorkspace]);

  useEffect(() => {
    if (chatListOpen) {
      const fadeTimer = setTimeout(() => {
        setSidebarOverlayFading(true);
      }, 200);
      const removeTimer = setTimeout(() => {
        setSidebarOverlayVisible(false);
        setSidebarOverlayLocked(false);
    requestAnimationFrame(() => {
      setSidebarOverlayFading(false);
    });
      }, 400);
      return () => { clearTimeout(fadeTimer); clearTimeout(removeTimer); };
    }
    let rafClear = 0;
    requestAnimationFrame(() => {
      cancelAnimationFrame(rafClear);
      rafClear = requestAnimationFrame(() => {
        setSidebarOverlayFading(false);
      });
    });
    let raf = 0;
    const handler = (e: MouseEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const inZone = e.clientX >= 0 && e.clientX <= SIDEBAR_WIDTH;
        if (!inZone) {
          setSidebarOverlayVisible(false);
          setSidebarOverlayLocked(false);
        }
      });
    };
    window.addEventListener('mousemove', handler);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('mousemove', handler); };
  }, [chatListOpen, SIDEBAR_WIDTH]);

  useEffect(() => {
    const handler = () => {
      setSidebarOverlayVisible(false);
      setSidebarOverlayLocked(false);
    };
    window.addEventListener('sidebar-item-clicked', handler);
    return () => window.removeEventListener('sidebar-item-clicked', handler);
  }, []);

  const [workingDirectory, setWorkingDirectory] = useState("");
  const [workspaceDirectory, setWorkspaceDirectory] = useState("");
  const [sessionTitle, setSessionTitle] = useState("");
  const [streamingSessionId, setStreamingSessionId] = useState("");
  const [pendingApprovalSessionId, setPendingApprovalSessionId] = useState("");
  const [isUserBound, setIsUserBound] = useState(false);

  const effectiveSessionId = isSpecificChatPage ? sessionId : "";

  const {
    activeStreamingSessions,
    pendingApprovalSessionIds,
    pendingQuestionSessionIds,
    completedSessions,
    markSessionRead,
  } = useCronHandler(effectiveSessionId);
  const effectiveStreamingSessionId = streamingSessionId && activeStreamingSessions.has(streamingSessionId)
    ? streamingSessionId
    : '';

  const resolveBaseDir = useCallback(
    (filePath: string): string | undefined => {
      const normalize = (p: string) => p.replace(/\\/g, '/');
      const normalizedPath = normalize(filePath);
      const dirs = [
        workingDirectory,
        workspaceDirectory,
      ].filter(Boolean);
      for (const dir of dirs) {
        const normalizedDir = normalize(dir);
        if (normalizedPath.startsWith(normalizedDir + '/') || normalizedPath === normalizedDir) {
          return dir;
        }
      }
      return undefined;
    },
    [workingDirectory, workspaceDirectory]
  );

  const panelContextValue = useMemo(
    () => ({
      rightWorkspace,
      chatListOpen,
      setChatListOpen,
      workingDirectory,
      setWorkingDirectory,
      workspaceDirectory,
      setWorkspaceDirectory,
      sessionId,
      setSessionId,
      sessionTitle,
      setSessionTitle,
      streamingSessionId: effectiveStreamingSessionId,
      setStreamingSessionId,
      pendingApprovalSessionId,
      setPendingApprovalSessionId,
      isUserBound,
      setIsUserBound,
      resolveBaseDir,
    }),
    [rightWorkspace, chatListOpen, setChatListOpen, workingDirectory, workspaceDirectory, sessionId, sessionTitle, effectiveStreamingSessionId, pendingApprovalSessionId, isUserBound, resolveBaseDir]
  );

  const streamingContextValue = useMemo(
    () => ({
      activeStreamingSessions,
      pendingApprovalSessionIds,
      pendingQuestionSessionIds,
      completedSessions,
      markSessionRead,
    }),
    [activeStreamingSessions, pendingApprovalSessionIds, pendingQuestionSessionIds, completedSessions, markSessionRead]
  );

  const isPreviewPage = pathname === '/preview';

  if (isPreviewPage) {
    return (
      <AppRouterProvider router={router}>
        <AntdProvider>
          <TooltipProvider delayDuration={300}>
            <ErrorBoundary>{children}</ErrorBoundary>
          </TooltipProvider>
        </AntdProvider>
      </AppRouterProvider>
    );
  }

  return (
    <AppRouterProvider router={router}>
    <AntdProvider>
    <PanelContext.Provider value={panelContextValue}>
      <StreamingContext.Provider value={streamingContextValue}>
       <TooltipProvider delayDuration={300}>
          <div className="flex h-screen overflow-hidden">
            <ErrorBoundary>
              <NavRail
                open={chatListOpen}
                width={SIDEBAR_WIDTH}
                showUpdateButton
              />
            </ErrorBoundary>
            <div className="flex min-w-[320px] flex-1 flex-col overflow-hidden bg-sidebar">
              {!isSpecificChatPage ? (
                <div className="flex flex-1 min-h-0 flex-col overflow-hidden rounded-xl border border-border/30 bg-background">
                  <div
                    className="flex h-11 shrink-0 items-center justify-end px-2"
                    style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
                  >
                    <WindowControls />
                  </div>
                  <main className="relative flex-1 overflow-hidden">
                    <ErrorBoundary>{children}</ErrorBoundary>
                  </main>
                </div>
              ) : (
                <main className="relative flex-1 overflow-hidden">
                  <ErrorBoundary>{children}</ErrorBoundary>
                </main>
              )}
            </div>
          </div>

          {chatListOpen && !sidebarOverlayVisible ? (
            <div
              className="fixed top-[6px] z-[52] flex items-center"
              style={{ left: isMac ? 82 : 8, WebkitAppRegion: 'no-drag' } as React.CSSProperties}
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="text-muted-foreground hover:text-foreground"
                    onClick={() => { setChatListOpen(false); setSidebarOverlayLocked(true); }}
                    aria-label={t('nav.toggleSidebar')}
                  >
                    <SidebarSimple size={16} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="flex items-center gap-2">
                  <span>{t('nav.toggleSidebar')}</span>
                  <span className="text-muted-foreground">{isMac ? '⌘B' : 'Ctrl+B'}</span>
                </TooltipContent>
              </Tooltip>
            </div>
          ) : null}
          {!chatListOpen && (
            <>
              {autoApproveEnabled && (
                <div
                  data-auto-approve-collapsed-warning
                  aria-hidden="true"
                  className="pointer-events-none fixed left-0 top-0 bottom-0 z-[50] w-[3px] bg-status-error"
                />
              )}
              <div
                data-sidebar-fixed-controls
                className="pointer-events-none fixed top-[6px] z-[52] flex items-center"
                style={{ left: isMac ? 82 : 8, WebkitAppRegion: 'no-drag' } as React.CSSProperties}
                onMouseEnter={() => { if (!sidebarOverlayLocked) setSidebarOverlayVisible(true); }}
              >
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="pointer-events-auto text-muted-foreground hover:text-foreground"
                      onClick={() => setChatListOpen(true)}
                      aria-label={t('nav.toggleSidebar')}
                    >
                      <SidebarSimple size={16} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" className="flex items-center gap-2">
                    <span>{t('nav.toggleSidebar')}</span>
                    <span className="text-muted-foreground">{isMac ? '⌘B' : 'Ctrl+B'}</span>
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="pointer-events-auto text-muted-foreground hover:text-foreground"
                      onClick={() => navigateToNewChat(router)}
                      aria-label={t('chat.newConversation')}
                    >
                      <NotePencil size={16} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" className="flex items-center gap-2">
                    <span>{t('chat.newConversation')}</span>
                    <span className="text-muted-foreground">{isMac ? '⌘N' : 'Ctrl+N'}</span>
                  </TooltipContent>
                </Tooltip>
              </div>
              <div
                className="pointer-events-auto fixed left-0 top-11 bottom-0 z-30"
                style={{ width: 12, WebkitAppRegion: 'no-drag' } as React.CSSProperties}
                onMouseEnter={() => { if (!sidebarOverlayLocked) setSidebarOverlayVisible(true); }}
              />
            </>
          )}
          {(!chatListOpen || sidebarOverlayVisible) && (
            <div
              data-sidebar-overlay
              className={cn(
                "fixed top-0 left-0 h-screen flex overflow-hidden rounded-r-lg",
                "transition-[width,opacity] duration-200",
                "shadow-xl border-r border-border/30",
                "z-[51] pointer-events-auto",
              )}
              style={{
                width: sidebarOverlayFading || (!sidebarOverlayLocked && sidebarOverlayVisible) ? SIDEBAR_WIDTH : 0,
                opacity: !sidebarOverlayLocked && sidebarOverlayVisible && !sidebarOverlayFading ? 1 : 0,
              }}
            >
              <NavRail open={true} width={SIDEBAR_WIDTH} />
            </div>
          )}

          <Toaster />
          <GlobalSessionSearch />
          <ShutdownConfirmDialog />
          <SessionNotificationBridge
            activeSessionId={effectiveSessionId}
            onSessionRead={markSessionRead}
          />

        </TooltipProvider>
      </StreamingContext.Provider>
    </PanelContext.Provider>
    </AntdProvider>
    </AppRouterProvider>
  );
}
