'use client';

import { useState, useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import {
  TreeStructure,
  PencilSimple,
  Brain,
  MagnifyingGlass,
} from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { usePanel } from '@/hooks/usePanel';
import { useTranslation } from '@/hooks/useTranslation';
import { showToast } from '@/hooks/useToast';
import { WindowControls } from '@/components/layout/WindowControls';
import { cn } from '@/lib/utils';
import { updateCachedSessionTitle } from '@/lib/session-cache';
import { SessionExportMenu } from './SessionExportMenu';

const sessionHasMemory = new Map<string, boolean>();

export function ChatToolbar({ children }: { children?: ReactNode }) {
  const {
    sessionTitle,
    setSessionTitle,
    sessionId,
    workingDirectory,
    fileTreeOpen,
    setFileTreeOpen,
    chatListOpen,
    previewOpen,
    setPreviewOpen,
    previewFile,
    setPreviewFile,
    fileTreeOverlayVisible,
    setFileTreeOverlayVisible,
    fileTreeOverlayLocked,
    setFileTreeOverlayLocked,
  } = usePanel();
  const { t } = useTranslation();

  const [isMac] = useState(() => {
    if (typeof window === 'undefined') return false;
    return (window as unknown as { electronAPI?: { versions?: { platform?: string } } }).electronAPI?.versions?.platform === 'darwin';
  });

  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [sessionSearchState, setSessionSearchState] = useState({ sessionId: '', open: false });
  const isSessionSearchOpen = sessionSearchState.sessionId === sessionId && sessionSearchState.open;
  const titleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handleSearchState = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string; open?: boolean }>).detail;
      if (detail?.sessionId) {
        setSessionSearchState({ sessionId: detail.sessionId, open: Boolean(detail.open) });
      }
    };
    window.addEventListener('session-search-state-changed', handleSearchState);
    return () => window.removeEventListener('session-search-state-changed', handleSearchState);
  }, []);

  const isAutoWorkspace = /[\\/]\.zerone[\\/]workspace[\\/][a-f0-9]{32}$/i.test(workingDirectory || '');
  const canShowMemory = useMemo(() => {
    if (!workingDirectory) {
      return sessionId ? (sessionHasMemory.get(sessionId) ?? false) : false;
    }
    const has = !isAutoWorkspace;
    if (sessionId) sessionHasMemory.set(sessionId, has);
    return has;
  }, [workingDirectory, isAutoWorkspace, sessionId]);

  const isMemoryPreviewOpen = previewOpen && !!previewFile
    && /[\\/]\.zerone[\\/]memories[\\/]\.workspaces[\\/]/.test(previewFile);

  const handleToggleWorkspaceMemory = useCallback(async () => {
    if (!workingDirectory) return;
    if (isMemoryPreviewOpen) {
      setPreviewOpen(false);
      return;
    }
    if (fileTreeOverlayVisible) {
      setFileTreeOverlayVisible(false);
      setFileTreeOverlayLocked(false);
    }
    try {
      const res = await fetch(`/api/memory/projection?workingDirectory=${encodeURIComponent(workingDirectory)}`);
      const data = await res.json();
      if (res.ok && data.workspacePath) {
        setPreviewFile(data.workspacePath);
        setPreviewOpen(true);
      }
    } catch { /* silent */ }
  }, [
    fileTreeOverlayVisible,
    isMemoryPreviewOpen,
    setFileTreeOverlayLocked,
    setFileTreeOverlayVisible,
    setPreviewFile,
    setPreviewOpen,
    workingDirectory,
  ]);

  const handleStartEditTitle = useCallback(() => {
    setEditTitle(sessionTitle || t('chat.newConversation'));
    setIsEditingTitle(true);
  }, [sessionTitle, t]);

  useEffect(() => {
    const handleRenameShortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      const key = event.key.toLocaleLowerCase();
      if (key === 'e' && sessionId && !isEditingTitle) {
        event.preventDefault();
        event.stopPropagation();
        handleStartEditTitle();
        return;
      }
      if (key === 'm' && canShowMemory) {
        event.preventDefault();
        event.stopPropagation();
        void handleToggleWorkspaceMemory();
      }
    };

    window.addEventListener('keydown', handleRenameShortcut, true);
    return () => window.removeEventListener('keydown', handleRenameShortcut, true);
  }, [canShowMemory, handleStartEditTitle, handleToggleWorkspaceMemory, isEditingTitle, sessionId]);

  const handleSaveTitle = useCallback(async () => {
    const trimmed = editTitle.trim();
    if (!trimmed) {
      setIsEditingTitle(false);
      return;
    }
    try {
      const res = await fetch(`/api/chat/sessions/${sessionId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: trimmed }),
      });
      if (res.ok) {
        setSessionTitle(trimmed);
        updateCachedSessionTitle(sessionId, trimmed);
        window.dispatchEvent(new CustomEvent('session-updated', { detail: { id: sessionId, title: trimmed } }));
      }
    } catch {
      showToast({ type: 'error', message: t('error.titleSaveFailed') });
    }
    setIsEditingTitle(false);
  }, [editTitle, sessionId, setSessionTitle, t]);

  const handleTitleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      handleSaveTitle();
    } else if (e.key === 'Escape') {
      setIsEditingTitle(false);
    }
  }, [handleSaveTitle]);

  useEffect(() => {
    if (isEditingTitle && titleInputRef.current) {
      titleInputRef.current.focus();
      titleInputRef.current.select();
    }
  }, [isEditingTitle]);

  const projectName = workingDirectory ? workingDirectory.split(/[\\/]/).filter(Boolean).pop() || '' : '';

    return (<>
    <div
      className={cn(
        "flex h-11 shrink-0 items-center gap-2 bg-background px-2 border-b",
        (fileTreeOpen || previewOpen) ? "border-border/40" : "border-transparent",
      )}
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
    >
      <div
        className="flex items-center gap-1.5 min-w-0 shrink transition-[padding-left] duration-200"
        style={{
          ...({ WebkitAppRegion: 'no-drag' } as React.CSSProperties),
          paddingLeft: !chatListOpen ? (isMac ? 136 : 60) : 0,
        }}
      >
        {sessionTitle && (
          isEditingTitle ? (
            <div style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
              <Input
                ref={titleInputRef}
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                onKeyDown={handleTitleKeyDown}
                onBlur={handleSaveTitle}
                className="h-7 text-sm max-w-[200px]"
              />
            </div>
          ) : (
            <div className="flex items-center gap-1 cursor-default max-w-[200px]">
              <h2 className="text-sm font-medium text-foreground/80 truncate pl-2">
                {sessionTitle}
              </h2>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={handleStartEditTitle}
                    className="shrink-0 text-muted-foreground hover:text-foreground h-7 w-7"
                    aria-label={t('chat.rename')}
                  >
                    <PencilSimple size={16} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="flex items-center gap-2">
                  <span>{t('chat.rename')}</span>
                  <span className="text-muted-foreground">{isMac ? '⌘E' : 'Ctrl+E'}</span>
                </TooltipContent>
              </Tooltip>
            </div>
          )
        )}

        {projectName && sessionTitle && (
          <span className="text-xs text-muted-foreground shrink-0">/</span>
        )}

        {projectName && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="text-xs text-muted-foreground shrink-0 hover:text-foreground transition-colors h-auto px-2 py-1.5"
                onClick={() => {
                  if (workingDirectory) {
                    if (window.electronAPI?.shell?.openPath) {
                      window.electronAPI.shell.openPath(workingDirectory);
                    } else {
                      fetch('/api/files/open', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ path: workingDirectory }),
                      }).catch(() => { });
                    }
                  }
                }}
              >
                {projectName}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              <p className="text-xs break-all">{workingDirectory}</p>
            </TooltipContent>
          </Tooltip>
        )}
        {children}
      </div>

      <div className="flex-1" />

      <div
        className="relative z-50 flex items-center gap-2"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        {sessionId && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={isSessionSearchOpen ? 'secondary' : 'ghost'}
                size="icon-sm"
                className={isSessionSearchOpen ? '' : 'text-muted-foreground hover:text-foreground'}
                onClick={() => window.dispatchEvent(new CustomEvent('open-session-search', {
                  detail: { toggle: true },
                }))}
                aria-label={t('search.inSession')}
              >
                <MagnifyingGlass size={16} />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="flex items-center gap-2">
              <span>{t('search.inSession')}</span>
              <span className="text-muted-foreground">{isMac ? '⌘F' : 'Ctrl+F'}</span>
            </TooltipContent>
          </Tooltip>
        )}

        {sessionId && <SessionExportMenu key={sessionId} sessionId={sessionId} />}

        {canShowMemory && (() => {
          return (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant={isMemoryPreviewOpen ? 'secondary' : 'ghost'}
                  size="icon-sm"
                  className={isMemoryPreviewOpen ? '' : 'text-muted-foreground hover:text-foreground'}
                  onMouseEnter={() => { if (!fileTreeOpen && !fileTreeOverlayLocked) setFileTreeOverlayVisible(true); }}
                  onClick={() => { void handleToggleWorkspaceMemory(); }}
                >
                  <Brain size={16} />
                  <span className="sr-only">{t('fileTree.workspaceMemory')}</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="flex items-center gap-2">
                <span>{t('fileTree.workspaceMemory')}</span>
                <span className="text-muted-foreground">{isMac ? '⌘M' : 'Ctrl+M'}</span>
              </TooltipContent>
            </Tooltip>
          );
        })()}

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={fileTreeOpen ? 'secondary' : 'ghost'}
              size="icon-sm"
              className={fileTreeOpen ? '' : 'text-muted-foreground hover:text-foreground'}
              onMouseEnter={() => { if (!fileTreeOpen && !fileTreeOverlayLocked) setFileTreeOverlayVisible(true); }}
              onClick={() => {
                if (fileTreeOverlayVisible && !fileTreeOpen) {
                  setFileTreeOpen(true);
                } else {
                  if (!fileTreeOpen) {
                    setFileTreeOverlayVisible(false);
                    setFileTreeOverlayLocked(false);
                  }
                  setFileTreeOpen(!fileTreeOpen);
                }
              }}
            >
              <TreeStructure size={16} />
              <span className="sr-only">{t('topBar.fileTree')}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="flex items-center gap-2">
            <span>{t('topBar.fileTree')}</span>
            <span className="text-muted-foreground">{isMac ? '⌘T' : 'Ctrl+T'}</span>
          </TooltipContent>
        </Tooltip>

        <WindowControls />
      </div>
    </div>
    </>
  );
}
