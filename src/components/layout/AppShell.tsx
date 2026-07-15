"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { usePathname, useRouter } from "next/navigation";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NavRail } from "./NavRail";
import { PanelContext, StreamingContext } from "@/hooks/usePanel";
import { SidebarSimple, NotePencil } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ErrorBoundary } from "./ErrorBoundary";
import { WindowControls } from "./WindowControls";

import { useCronScheduler } from "@/hooks/useCronScheduler";
import { useTranslation } from "@/hooks/useTranslation";
import { showToast } from "@/hooks/useToast";
import { Toaster } from '@/components/ui/toast';
import { useCronHandler } from "./use-cron-handler";
import { useSessionNotifications } from "@/hooks/useSessionNotifications";
import { SessionNotification } from "./SessionNotification";
import { AntdProvider } from './AntdProvider';

import type { CronTask } from '@zerone-agent/open-agent-sdk';

const getPreviewOpenKey = (sid: string) => `zerone:preview-open:${sid}`;
const getPreviewFileKey = (sid: string) => `zerone:preview-file:${sid}`;

const XL_BREAKPOINT = 1320;

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();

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
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [maxPreviewWidth, setMaxPreviewWidth] = useState(800);
  const [sidebarOverlayLocked, setSidebarOverlayLocked] = useState(false);
  const [sidebarOverlayVisible, setSidebarOverlayVisible] = useState(false);
  const [sidebarOverlayFading, setSidebarOverlayFading] = useState(false);
  const [fileTreeOverlayVisible, setFileTreeOverlayVisible] = useState(false);
  const [fileTreeOverlayLocked, setFileTreeOverlayLocked] = useState(false);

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
  const [extraDirectories, setExtraDirectories] = useState<string[]>([]);
  const [sessionId, setSessionId] = useState("");
  const [sessionTitle, setSessionTitle] = useState("");
  const [streamingSessionId, setStreamingSessionId] = useState("");
  const [pendingApprovalSessionId, setPendingApprovalSessionId] = useState("");
  const [isUserBound, setIsUserBound] = useState(false);

  const effectiveSessionId = isSpecificChatPage ? sessionId : "";

  const { activeStreamingSessions, pendingApprovalSessionIds, completedSessions, markSessionRead } = useCronHandler(effectiveSessionId);
  const { currentNotification, handleNavigate: handleNotificationNavigate } = useSessionNotifications(effectiveSessionId, markSessionRead);
  const { t } = useTranslation();

  const effectiveStreamingSessionId = streamingSessionId && activeStreamingSessions.has(streamingSessionId)
    ? streamingSessionId
    : '';

  const handleCronFire = useCallback(async (task: CronTask) => {
    console.log("[cron] SSE notification: task fired", task.id);

    const taskLabel = (task as { name?: string }).name || task.prompt?.slice(0, 40) || task.id;
    showToast({
      type: 'info',
      message: t('cron.fired', { name: taskLabel }),
    });
  }, [t]);

  useCronScheduler(handleCronFire);

  useEffect(() => {
    if (typeof window !== 'undefined' && (window as unknown as { electronAPI?: { sync?: { start: () => void } } }).electronAPI?.sync?.start) {
      (window as unknown as { electronAPI?: { sync?: { start: () => void } } }).electronAPI!.sync!.start();
    }
  }, []);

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
  const [previewMode, setPreviewModeRaw] = useState<"file" | "diff">("file");

  const setPreviewFile = useCallback((path: string | null, mode: "file" | "diff" = "file") => {
    setPreviewModeRaw(mode);
    if (path && window.electronAPI?.preview?.isOpen?.()) {
      const normalize = (p: string) => p.replace(/\\/g, '/');
      const normalizedPath = normalize(path);
      const dirs = [workingDirectory, workspaceDirectory, ...extraDirectories].filter(Boolean);
      let baseDir: string | undefined;
      for (const dir of dirs) {
        const normalizedDir = normalize(dir);
        if (normalizedPath.startsWith(normalizedDir + '/') || normalizedPath === normalizedDir) {
          baseDir = dir;
          break;
        }
      }
      window.electronAPI.preview.open(path, baseDir, mode);
      return;
    }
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
  }, [sessionId, setPreviewOpen, workingDirectory, workspaceDirectory, extraDirectories]);

  const [prevSessionId, setPrevSessionId] = useState(sessionId);
  if (sessionId !== prevSessionId) {
    setPrevSessionId(sessionId);
    if (typeof window !== 'undefined') {
      if (!sessionId) {
        setPreviewOpenRaw(false);
        setPreviewFileRaw(null);
        setPreviewModeRaw("file");
      } else {
        const openKey = getPreviewOpenKey(sessionId);
        const fileKey = getPreviewFileKey(sessionId);
        setPreviewOpenRaw(localStorage.getItem(openKey) === 'true');
        setPreviewFileRaw(localStorage.getItem(fileKey));
        setPreviewModeRaw("file");
      }
    }
  }

  useEffect(() => {
    const xlMql = window.matchMedia(`(min-width: ${XL_BREAKPOINT}px)`);
    const xlHandler = (e: MediaQueryListEvent) => {
      if (!e.matches) {
        setChatListOpenRaw(false);
        localStorage.setItem("zerone:chatlist-open", "false");
        fetch("/api/settings/app", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ settings: { chatlist_open: "false" } }),
        }).catch(() => {});
      }
    };

    xlMql.addEventListener("change", xlHandler);
    return () => {
      xlMql.removeEventListener("change", xlHandler);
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
      previewFile,
      previewMode,
      setPreviewFile,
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
    [chatListOpen, setChatListOpen, fileTreeOpen, setFileTreeOpen, previewOpen, setPreviewOpen, terminalOpen, workingDirectory, workspaceDirectory, extraDirectories, sessionId, sessionTitle, effectiveStreamingSessionId, pendingApprovalSessionId, previewFile, previewMode, setPreviewFile, isUserBound, maxPreviewWidth, fileTreeOverlayVisible, fileTreeOverlayLocked, resolveBaseDir]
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
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground hover:text-foreground"
                onClick={() => { setChatListOpen(false); setSidebarOverlayLocked(true); }}
              >
                <SidebarSimple size={16} />
              </Button>
            </div>
          ) : null}
          {!chatListOpen && (
            <>
              <div
                className="pointer-events-none fixed top-[6px] z-50 flex items-center"
                style={{ left: isMac ? 82 : 8, WebkitAppRegion: 'no-drag' } as React.CSSProperties}
                onMouseEnter={() => { if (!sidebarOverlayLocked) setSidebarOverlayVisible(true); }}
              >
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="pointer-events-auto text-muted-foreground hover:text-foreground"
                  onClick={() => setChatListOpen(true)}
                >
                  <SidebarSimple size={16} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="pointer-events-auto text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    router.push("/chat");
                    router.refresh();
                  }}
                >
                  <NotePencil size={16} />
                </Button>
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
                "z-40 pointer-events-auto",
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
