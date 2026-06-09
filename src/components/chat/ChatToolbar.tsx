'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import {
  TreeStructure,
  PencilSimple,
  SidebarSimple,
  Brain,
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

export function ChatToolbar() {
  const {
    sessionTitle,
    setSessionTitle,
    sessionId,
    workingDirectory,
    fileTreeOpen,
    setFileTreeOpen,
    chatListOpen,
    setChatListOpen,
    previewOpen,
    setPreviewOpen,
    previewFile,
    setPreviewFile,
  } = usePanel();
  const { t } = useTranslation();

  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const titleInputRef = useRef<HTMLInputElement>(null);

  const isAutoWorkspace = /[\\/]\.yione[\\/]workspace[\\/][a-f0-9]{32}$/i.test(workingDirectory || '');
  const canShowMemory = !!workingDirectory && !isAutoWorkspace;

  const handleStartEditTitle = useCallback(() => {
    setEditTitle(sessionTitle || t('chat.newConversation'));
    setIsEditingTitle(true);
  }, [sessionTitle, t]);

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
        className="flex items-center gap-1.5 min-w-0 shrink"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground hover:text-foreground shrink-0"
              onClick={() => setChatListOpen(!chatListOpen)}
            >
              <SidebarSimple size={16} />
              <span className="sr-only">{chatListOpen ? t('topBar.collapseChatList') : t('topBar.expandChatList')}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {chatListOpen ? t('topBar.collapseChatList') : t('topBar.expandChatList')}
          </TooltipContent>
        </Tooltip>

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
              <h2 className="text-sm font-medium text-foreground/80 truncate">
                {sessionTitle}
              </h2>
              <Button
                variant="ghost"
                size="icon"
                onClick={handleStartEditTitle}
                className="shrink-0 h-auto w-auto p-0.5"
              >
                <PencilSimple size={12} className="text-muted-foreground" />
              </Button>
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
                className="text-xs text-muted-foreground shrink-0 hover:text-foreground transition-colors h-auto p-0"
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
      </div>

      <div className="flex-1" />

      <div
        className="flex items-center gap-2"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        {canShowMemory && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={previewOpen && previewFile && /[\\/]\.yione[\\/]memories[\\/]\.workspaces[\\/]/.test(previewFile) ? 'secondary' : 'ghost'}
                size="icon-sm"
                className={previewOpen && previewFile && /[\\/]\.yione[\\/]memories[\\/]\.workspaces[\\/]/.test(previewFile) ? '' : 'text-muted-foreground hover:text-foreground'}
                onClick={async () => {
                  if (!workingDirectory) return;
                  try {
                    const res = await fetch(`/api/memory?workingDirectory=${encodeURIComponent(workingDirectory)}`);
                    const data = await res.json();
                    if (data.workspacePath) {
                      setPreviewFile(data.workspacePath);
                      setPreviewOpen(true);
                    }
                  } catch { /* silent */ }
                }}
              >
                <Brain size={16} />
                <span className="sr-only">{t('fileTree.workspaceMemory')}</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t('fileTree.workspaceMemory')}</TooltipContent>
          </Tooltip>
        )}

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={fileTreeOpen ? 'secondary' : 'ghost'}
              size="icon-sm"
              className={fileTreeOpen ? '' : 'text-muted-foreground hover:text-foreground'}
              onClick={() => setFileTreeOpen(!fileTreeOpen)}
            >
              <TreeStructure size={16} />
              <span className="sr-only">{t('topBar.fileTree')}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('topBar.fileTree')}</TooltipContent>
        </Tooltip>

        <WindowControls />
      </div>
    </div>
    </>
  );
}
