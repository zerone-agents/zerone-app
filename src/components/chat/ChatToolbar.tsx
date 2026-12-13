'use client';

import { useState, useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import {
  SidebarSimple,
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
import type { RightWorkspaceController } from '@/hooks/useRightWorkspace';
import { useTranslation } from '@/hooks/useTranslation';
import { showToast } from '@/hooks/useToast';
import { WindowControls } from '@/components/layout/WindowControls';
import { cn } from '@/lib/utils';
import { updateCachedSessionTitle } from '@/lib/session-cache';
import { normalizeWorkspacePath } from '@/lib/workspace/path';
import { SessionExportMenu } from './SessionExportMenu';

const sessionHasMemory = new Map<string, boolean>();

function openMemoryInController(rightWorkspace: RightWorkspaceController, memoryPath: string) {
  const normalizedMemoryPath = normalizeWorkspacePath(memoryPath);
  const existingTab = rightWorkspace.state.tabs.find(tab => (
    tab.kind === 'file'
    && !!tab.state.currentPath
    && normalizeWorkspacePath(tab.state.currentPath) === normalizedMemoryPath
  ));
  if (existingTab) {
    rightWorkspace.activateTab(existingTab.id);
  } else {
    rightWorkspace.createTab('file', { file: { currentPath: memoryPath } });
  }
  rightWorkspace.openWorkspace();
}

export function ChatToolbar({ children }: { children?: ReactNode }) {
  const {
    sessionTitle,
    setSessionTitle,
    sessionId,
    workingDirectory,
    rightWorkspace,
    chatListOpen,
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
  const rightWorkspaceRef = useRef(rightWorkspace);
  const sessionIdRef = useRef(sessionId);
  const memoryOpenInFlightRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    rightWorkspaceRef.current = rightWorkspace;
    sessionIdRef.current = sessionId;
  }, [rightWorkspace, sessionId]);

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

  const workspaceOpen = rightWorkspace.state.open;
  const isMemoryPreviewOpen = workspaceOpen && rightWorkspace.state.tabs.some(tab => (
    tab.id === rightWorkspace.state.activeTabId
    && tab.kind === 'file'
    && !!tab.state.currentPath
    && /[\\/]\.zerone[\\/]memories[\\/]\.workspaces[\\/]/.test(normalizeWorkspacePath(tab.state.currentPath))
  ));

  const handleToggleWorkspaceMemory = useCallback(async () => {
    if (!workingDirectory) return;
    const originSessionId = sessionIdRef.current;
    // Coalesce only requests for the same session; a pending request in another
    // session must not block this session's memory click.
    const inFlight = memoryOpenInFlightRef.current;
    if (inFlight.has(originSessionId)) return;
    inFlight.add(originSessionId);
    try {
      const res = await fetch(`/api/memory/projection?workingDirectory=${encodeURIComponent(workingDirectory)}`);
      const data = await res.json();
      if (sessionIdRef.current !== originSessionId) return;
      if (res.ok && data.workspacePath) {
        openMemoryInController(rightWorkspaceRef.current, data.workspacePath);
      }
    } catch { /* silent */ } finally {
      // Clear only this session's slot so a late resolve in session A cannot
      // clear an in-flight guard belonging to session B.
      inFlight.delete(originSessionId);
    }
  }, [workingDirectory]);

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

  const searchControl = sessionId ? (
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
  ) : null;

  const memoryControl = canShowMemory ? (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={isMemoryPreviewOpen ? 'secondary' : 'ghost'}
          size="icon-sm"
          className={isMemoryPreviewOpen ? '' : 'text-muted-foreground hover:text-foreground'}
          onClick={() => { void handleToggleWorkspaceMemory(); }}
          aria-label={t('fileTree.workspaceMemory')}
        >
          <Brain size={16} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="flex items-center gap-2">
        <span>{t('fileTree.workspaceMemory')}</span>
        <span className="text-muted-foreground">{isMac ? '⌘M' : 'Ctrl+M'}</span>
      </TooltipContent>
    </Tooltip>
  ) : null;

    return (<>
    <div
      className={cn(
        "flex h-11 shrink-0 items-center gap-2 bg-background px-2 border-b",
        workspaceOpen ? "border-border/40" : "border-transparent",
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

      {workspaceOpen && (
        <div
          className="flex items-center gap-2"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          {searchControl}
          {memoryControl}
        </div>
      )}

      <div className="flex-1" />

      <div
        className="relative z-50 flex items-center gap-2"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        {!workspaceOpen && (
          <>
            {searchControl}
            {memoryControl}
          </>
        )}

        {sessionId && <SessionExportMenu key={sessionId} sessionId={sessionId} />}

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={workspaceOpen ? 'secondary' : 'ghost'}
              size="icon-sm"
              className={workspaceOpen ? '' : 'text-muted-foreground hover:text-foreground'}
              onClick={() => { rightWorkspace.toggleWorkspace(); }}
              aria-label={t('workspace.title')}
            >
              <SidebarSimple size={16} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="flex items-center gap-2">
            <span>{t('workspace.title')}</span>
            <span className="text-muted-foreground">{isMac ? '⌘T' : 'Ctrl+T'}</span>
          </TooltipContent>
        </Tooltip>

        {!workspaceOpen && <WindowControls />}
      </div>
    </div>
    </>
  );
}
