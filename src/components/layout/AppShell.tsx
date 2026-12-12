"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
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
import { AntdProvider } from './AntdProvider';
import { useTranslation } from "@/hooks/useTranslation";
import { GlobalSessionSearch } from "@/components/search/GlobalSessionSearch";
import { navigateToNewChat } from "@/lib/new-chat-navigation";
import { LAST_ACTIVE_SESSION_KEY } from '@/lib/navigation-state';
import { persistNavigationSettings } from '@/lib/navigation-state-client';
import { mayChangePreview } from '@/lib/preview-discard';
import { useRightWorkspace } from '@/hooks/useRightWorkspace';


const getPreviewOpenKey = (sid: string) => `zerone:preview-open:${sid}`;
const getPreviewFileKey = (sid: string) => `zerone:preview-file:${sid}`;

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { t } = useTranslation();
  const previewDiscardGuard = useRef<(() => boolean) | null>(null);
  const setPreviewDiscardGuard = useCallback((guard: (() => boolean) | null) => {
    previewDiscardGuard.current = guard;
  }, []);
  const [sessionId, setSessionId] = useState("");
  const rightWorkspace = useRightWorkspace(sessionId);
  const { confirmNavigation } = rightWorkspace;
  const confirmPreviewNavigation = useCallback(
    () => (previewDiscardGuard.current?.() ?? true) && confirmNavigation(),
    [confirmNavigation],
  );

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

  const [fileTreeOpen, setFileTreeOpenRaw] = useState(() => {
    if (typeof window === 'undefined') return false;
    const saved = localStorage.getItem('zerone:file-tree-open');
    return saved !== null ? saved === 'true' : false;
  });
  const setFileTreeOpen = useCallback((open: boolean) => {
    setFileTreeOpenRaw(open);
    localStorage.setItem('zerone:file-tree-open', String(open));
  }, []);
  const [previewOpen, setPreviewOpenRaw] = useState(false);
  const [maxPreviewWidth, setMaxPreviewWidth] = useState(800);
  const [sidebarOverlayLocked, setSidebarOverlayLocked] = useState(false);
  const [sidebarOverlayVisible, setSidebarOverlayVisible] = useState(false);
  const [sidebarOverlayFading, setSidebarOverlayFading] = useState(false);
  const [fileTreeOverlayVisible, setFileTreeOverlayVisible] = useState(false);
  const [fileTreeOverlayLocked, setFileTreeOverlayLocked] = useState(false);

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
        if (confirmPreviewNavigation()) navigateToNewChat(router);
        return;
      }

      if (key === 't' && isSpecificChatPage) {
        event.preventDefault();
        setFileTreeOpen(!fileTreeOpen);
        setFileTreeOverlayVisible(false);
        setFileTreeOverlayLocked(false);
      }
    };

    window.addEventListener('keydown', handleShortcut, true);
    return () => window.removeEventListener('keydown', handleShortcut, true);
  }, [chatListOpen, fileTreeOpen, isSpecificChatPage, pathname, router, setChatListOpen, setFileTreeOpen, confirmPreviewNavigation]);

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

  useEffect(() => {
    if (typeof window !== 'undefined') {
      localStorage.removeItem('zerone:preview-file');
    }
  }, []);

  const [workingDirectory, setWorkingDirectory] = useState("");
  const [workspaceDirectory, setWorkspaceDirectory] = useState("");
  const [sessionTitle, setSessionTitle] = useState("");
  const [streamingSessionId, setStreamingSessionId] = useState("");
  const [pendingApprovalSessionId, setPendingApprovalSessionId] = useState("");
  const [isUserBound, setIsUserBound] = useState(false);

  const effectiveSessionId = isSpecificChatPage ? sessionId : "";

  const { activeStreamingSessions, pendingApprovalSessionIds, completedSessions, markSessionRead } = useCronHandler(effectiveSessionId);
  const { currentNotification, handleNavigate: handleNotificationNavigate } = useSessionNotifications(effectiveSessionId, markSessionRead);
  const effectiveStreamingSessionId = streamingSessionId && activeStreamingSessions.has(streamingSessionId)
    ? streamingSessionId
    : '';

  useEffect(() => {
    if (typeof window !== 'undefined' && (window as unknown as { electronAPI?: { sync?: { start: () => void } } }).electronAPI?.sync?.start) {
      (window as unknown as { electronAPI?: { sync?: { start: () => void } } }).electronAPI!.sync!.start();
    }
  }, []);

  const setPreviewOpen = useCallback((open: boolean) => {
    if (!open && previewOpen && previewDiscardGuard.current && !previewDiscardGuard.current()) return;
    setPreviewOpenRaw(open);
    if (sessionId) {
      localStorage.setItem(getPreviewOpenKey(sessionId), String(open));
    }
  }, [sessionId, previewOpen]);

  const [previewFile, setPreviewFileRaw] = useState<string | null>(null);
  const [previewMode, setPreviewModeRaw] = useState<"file" | "diff">("file");
  const [previewRevision, setPreviewRevision] = useState<string | null>(null);

  const setPreviewFile = useCallback((path: string | null, mode: "file" | "diff" = "file", revision: string | null = null) => {
    if (!mayChangePreview(
      { path: previewFile, mode: previewMode, revision: previewRevision },
      { path, mode, revision },
      previewDiscardGuard.current,
    )) return false;
    setPreviewModeRaw(mode);
    setPreviewRevision(revision);
    if (path && !revision && window.electronAPI?.preview?.isOpen?.()) {
      const normalize = (p: string) => p.replace(/\\/g, '/');
      const normalizedPath = normalize(path);
      const dirs = [workingDirectory, workspaceDirectory].filter(Boolean);
      let baseDir: string | undefined;
      for (const dir of dirs) {
        const normalizedDir = normalize(dir);
        if (normalizedPath.startsWith(normalizedDir + '/') || normalizedPath === normalizedDir) {
          baseDir = dir;
          break;
        }
      }
      window.electronAPI.preview.open(path, baseDir, mode, sessionId || undefined);
      return true;
    }
    setPreviewFileRaw(path);
    if (path) {
      if (sessionId) {
        localStorage.setItem(getPreviewFileKey(sessionId), path);
      }
      setPreviewOpenRaw(true);
      if (sessionId) localStorage.setItem(getPreviewOpenKey(sessionId), 'true');
    } else {
      if (sessionId) {
        localStorage.removeItem(getPreviewFileKey(sessionId));
      }
      setPreviewOpenRaw(false);
      if (sessionId) localStorage.setItem(getPreviewOpenKey(sessionId), 'false');
    }
    return true;
  }, [sessionId, workingDirectory, workspaceDirectory, previewFile, previewMode, previewRevision]);

  const [prevSessionId, setPrevSessionId] = useState(sessionId);
  if (sessionId !== prevSessionId) {
    setPrevSessionId(sessionId);
    if (typeof window !== 'undefined') {
      if (!sessionId) {
        setPreviewOpenRaw(false);
        setPreviewFileRaw(null);
        setPreviewModeRaw("file");
        setPreviewRevision(null);
      } else {
        const openKey = getPreviewOpenKey(sessionId);
        const fileKey = getPreviewFileKey(sessionId);
        setPreviewOpenRaw(localStorage.getItem(openKey) === 'true');
        setPreviewFileRaw(localStorage.getItem(fileKey));
        setPreviewModeRaw("file");
        setPreviewRevision(null);
      }
    }
  }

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
      fileTreeOpen,
      setFileTreeOpen,
      previewOpen,
      setPreviewOpen,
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
      previewFile,
      previewMode,
      previewRevision,
      setPreviewFile,
      setPreviewDiscardGuard,
      confirmPreviewNavigation,
      isUserBound,
      setIsUserBound,
      maxPreviewWidth,
      setMaxPreviewWidth,
      fileTreeOverlayVisible,
      setFileTreeOverlayVisible,
      fileTreeOverlayLocked,
      setFileTreeOverlayLocked,
      resolveBaseDir,
    }),
    [rightWorkspace, chatListOpen, setChatListOpen, fileTreeOpen, setFileTreeOpen, previewOpen, setPreviewOpen, workingDirectory, workspaceDirectory, sessionId, sessionTitle, effectiveStreamingSessionId, pendingApprovalSessionId, previewFile, previewMode, previewRevision, setPreviewFile, setPreviewDiscardGuard, confirmPreviewNavigation, isUserBound, maxPreviewWidth, fileTreeOverlayVisible, fileTreeOverlayLocked, resolveBaseDir]
  );

  const streamingContextValue = useMemo(
    () => ({
      activeStreamingSessions,
      pendingApprovalSessionIds,
      completedSessions,
      markSessionRead,
    }),
    [activeStreamingSessions, pendingApprovalSessionIds, completedSessions, markSessionRead]
  );

  const isPreviewPage = pathname === '/preview';

  if (isPreviewPage) {
    return (
      <AntdProvider>
        <TooltipProvider delayDuration={300}>
          <ErrorBoundary>{children}</ErrorBoundary>
        </TooltipProvider>
      </AntdProvider>
    );
  }

  return (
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
              className="fixed top-[6px] z-50 flex items-center"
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
              <div
                className="pointer-events-none fixed top-[6px] z-50 flex items-center"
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
                      onClick={() => {
                        if (confirmPreviewNavigation()) navigateToNewChat(router);
                      }}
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
          <SessionNotification
            notification={currentNotification}
            onNavigate={handleNotificationNavigate}
            onDismissed={() => {}}
          />

        </TooltipProvider>
      </StreamingContext.Provider>
    </PanelContext.Provider>
    </AntdProvider>
  );
}
