'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSelectedLayoutSegment } from 'next/navigation';
import { ChatFilePanel } from '@/components/chat/ChatFilePanel';
import { SessionTodoPanel } from '@/components/chat/SessionTodoPanel';
import { SessionGitPanel } from '@/components/chat/SessionGitPanel';
import { FileTree } from '@/components/project/FileTree';
import { PreviewPanel } from '@/components/layout/panels/PreviewPanel';
import { usePanel } from '@/hooks/usePanel';
import { useTranslation } from '@/hooks/useTranslation';
import { showToast } from '@/hooks/useToast';
import { resolveSessionDirectory } from '@/lib/session-directory';
import { cn } from '@/lib/utils';

const CONVERSATION_MIN_WIDTH = 320;
const PREVIEW_MIN_WIDTH = 280;
const PREVIEW_WIDTH_KEY = 'zerone:preview-width';
const PREVIEW_DEFAULT_WIDTH = 480;

/** The /chat layout survives changes to [id], keeping directory panels mounted. */
export function ChatSessionShell({ children }: { children: ReactNode }) {
  const segment = useSelectedLayoutSegment();
  const isSession = segment !== null;
  const { fileTreeOpen, previewOpen, previewFile, previewMode, previewRevision, setPreviewFile,
    setPreviewDiscardGuard, setMaxPreviewWidth,
    fileTreeOverlayVisible, setFileTreeOverlayVisible, fileTreeOverlayLocked, setFileTreeOverlayLocked,
    workingDirectory, workspaceDirectory, sessionId, resolveBaseDir } = usePanel();
  const { t } = useTranslation();
  const [fileTreeCurrentWidth, setFileTreeCurrentWidth] = useState(() => {
    try { return parseInt(localStorage.getItem('zerone:file-tree-width') || '240', 10); } catch { return 240; }
  });
  const [previewWidth, setPreviewWidth] = useState(() => {
    if (typeof window === 'undefined') return PREVIEW_DEFAULT_WIDTH;
    try {
      const saved = localStorage.getItem(PREVIEW_WIDTH_KEY);
      if (saved) return Math.max(PREVIEW_MIN_WIDTH, parseInt(saved, 10));
    } catch {}
    return PREVIEW_DEFAULT_WIDTH;
  });
  const handlePreviewWidthChange = useCallback((next: number) => {
    const clamped = Math.max(PREVIEW_MIN_WIDTH, Math.min(800, next));
    setPreviewWidth(clamped);
    try { localStorage.setItem(PREVIEW_WIDTH_KEY, String(clamped)); } catch {}
  }, []);
  const handlePreviewOpenExternal = useCallback(() => {
    if (!previewFile || !window.electronAPI?.preview?.open) return;
    window.electronAPI.preview.open(previewFile, resolveBaseDir(previewFile), previewMode, sessionId || undefined);
  }, [previewFile, previewMode, resolveBaseDir, sessionId]);
  const handlePreviewOpenFile = useCallback((path: string) => { setPreviewFile(path); }, [setPreviewFile]);
  const handlePreviewClose = useCallback(() => { setPreviewFile(null); }, [setPreviewFile]);
  const handlePreviewDiscardGuard = useCallback(
    (_tabId: string, guard: (() => boolean) | null) => setPreviewDiscardGuard(guard),
    [setPreviewDiscardGuard],
  );
  const [viewportWidth, setViewportWidth] = useState<number | null>(null);
  const [fileTreeOverlayFading, setFileTreeOverlayFading] = useState(false);

  useEffect(() => {
    const resize = () => setViewportWidth(window.innerWidth);
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  useEffect(() => {
    const handler = () => {
      try { setFileTreeCurrentWidth(parseInt(localStorage.getItem('zerone:file-tree-width') || '240', 10)); } catch { /* Keep the current width. */ }
    };
    window.addEventListener('file-tree-resized', handler);
    return () => window.removeEventListener('file-tree-resized', handler);
  }, []);

  useEffect(() => {
    if (!isSession) return;
    if (fileTreeOpen) {
      const fadeTimer = setTimeout(() => setFileTreeOverlayFading(true), 200);
      const removeTimer = setTimeout(() => {
        setFileTreeOverlayVisible(false);
        setFileTreeOverlayLocked(false);
        setFileTreeOverlayFading(false);
      }, 400);
      return () => { clearTimeout(fadeTimer); clearTimeout(removeTimer); };
    }
    const resetFadeTimer = setTimeout(() => setFileTreeOverlayFading(false), 0);
    let raf = 0;
    const handler = (event: MouseEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (fileTreeOverlayLocked) return;
        if (event.clientX < window.innerWidth - (fileTreeCurrentWidth || 240)) setFileTreeOverlayVisible(false);
      });
    };
    window.addEventListener('mousemove', handler);
    return () => { clearTimeout(resetFadeTimer); cancelAnimationFrame(raf); window.removeEventListener('mousemove', handler); };
  }, [isSession, fileTreeOpen, fileTreeOverlayLocked, fileTreeCurrentWidth, setFileTreeOverlayVisible, setFileTreeOverlayLocked]);

  const maxPreviewWidth = useMemo(() => Math.max(PREVIEW_MIN_WIDTH,
    (viewportWidth ?? 1024) - 240 - (fileTreeOpen ? fileTreeCurrentWidth : 0) - CONVERSATION_MIN_WIDTH - 12),
  [viewportWidth, fileTreeOpen, fileTreeCurrentWidth]);
  const previousMaxPreviewWidth = useRef<number | null>(null);
  useEffect(() => {
    if (isSession && previousMaxPreviewWidth.current !== maxPreviewWidth) {
      previousMaxPreviewWidth.current = maxPreviewWidth;
      setMaxPreviewWidth(maxPreviewWidth);
    }
  }, [isSession, maxPreviewWidth, setMaxPreviewWidth]);

  const handleOverlayFileSelect = useCallback((path: string) => {
    if (maxPreviewWidth < PREVIEW_MIN_WIDTH) {
      showToast({ type: 'warning', message: t('preview.insufficientSpace') });
      return;
    }
    setPreviewFile(previewFile === path ? null : path);
    setFileTreeOverlayVisible(false);
  }, [previewFile, setPreviewFile, maxPreviewWidth, t, setFileTreeOverlayVisible]);
  const handleOverlayFileAdd = useCallback((path: string) => {
    window.dispatchEvent(new CustomEvent('attach-file-to-chat', { detail: { path, baseDir: resolveBaseDir(path) } }));
  }, [resolveBaseDir]);

  if (!isSession) return children;

  return (
    <div className="grid h-full min-h-0 rounded-xl overflow-hidden border border-border/30 bg-background"
      style={{ gridTemplateColumns: 'minmax(320px, 1fr) auto', gridTemplateRows: 'auto minmax(0, 1fr)' }}>
      {children}
      <div className="col-start-2 row-start-2 flex min-h-0 overflow-hidden">
        <PreviewPanel
          tabId="legacy-preview"
          sessionId={sessionId}
          filePath={previewFile}
          mode={previewMode}
          revision={previewRevision}
          baseDir={previewFile ? resolveBaseDir(previewFile) : undefined}
          active={previewOpen && !!previewFile}
          open={previewOpen && !!previewFile}
          maxWidth={maxPreviewWidth}
          width={previewWidth}
          onWidthChange={handlePreviewWidthChange}
          onOpenExternal={handlePreviewOpenExternal}
          onOpenFile={handlePreviewOpenFile}
          onClose={handlePreviewClose}
          registerDiscardGuard={handlePreviewDiscardGuard}
        />
        <ChatFilePanel open={fileTreeOpen} />
      </div>
      {(!fileTreeOpen || fileTreeOverlayVisible) && (
        <div className={cn('fixed top-11 right-0 bottom-0 flex overflow-hidden rounded-l-lg',
          'transition-[width,opacity] duration-200', 'shadow-xl border-l border-border/30', 'z-60 pointer-events-auto bg-background')}
          style={{ width: fileTreeOverlayFading || (fileTreeOverlayVisible && !fileTreeOverlayLocked) ? fileTreeCurrentWidth : 0,
            opacity: fileTreeOverlayVisible && !fileTreeOverlayLocked && !fileTreeOverlayFading ? 1 : 0 }}>
          <div className="flex h-full flex-1 flex-col bg-background overflow-hidden">
            <div className="flex-1 min-h-0">
              {fileTreeOverlayVisible && <FileTree key={resolveSessionDirectory(workingDirectory, workspaceDirectory)}
                instanceId="legacy-chat-session-shell-overlay"
                workingDirectory={workingDirectory} workspaceDirectory={workspaceDirectory}
                onFileSelect={handleOverlayFileSelect} onFileAdd={handleOverlayFileAdd} />}
            </div>
            <SessionGitPanel />
            <SessionTodoPanel />
          </div>
        </div>
      )}
    </div>
  );
}
