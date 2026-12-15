'use client';

import { useEffect, useState, type KeyboardEvent } from 'react';
import { WindowControls } from '@/components/layout/WindowControls';
import { ResizeHandle } from '@/components/layout/ResizeHandle';
import { WorkspaceTabBar } from './WorkspaceTabBar';
import { WorkspaceLauncher } from './WorkspaceLauncher';
import { BrowserWorkspaceTab } from './BrowserWorkspaceTab';
import { FileWorkspaceTab } from './FileWorkspaceTab';
import { TerminalWorkspaceTab } from './TerminalWorkspaceTab';
import { WorkspaceSharedPanels } from './WorkspaceSharedPanels';
import { useTranslation } from '@/hooks/useTranslation';
import { usePanel } from '@/hooks/usePanel';
import { translate, type TranslationKey } from '@/i18n';
import { resolveSessionDirectory } from '@/lib/session-directory';
import { WORKSPACE_LIMITS } from '@/lib/workspace/types';
import { cn } from '@/lib/utils';

const CONVERSATION_MIN_WIDTH = 320;
const WORKSPACE_GAP = 24;
const LEFT_SIDEBAR_WIDTH = 240;
const KEYBOARD_RESIZE_STEP = 16;

interface RightWorkspacePanelProps {
  fullscreen?: boolean;
  onFullscreenChange?: (fullscreen: boolean) => void;
}

export function RightWorkspacePanel({ fullscreen, onFullscreenChange }: RightWorkspacePanelProps) {
  const {
    rightWorkspace: controller,
    chatListOpen,
    workingDirectory,
    workspaceDirectory,
    sessionId,
  } = usePanel();
  const { locale } = useTranslation();
  const t = (key: TranslationKey) => translate(locale, key);
  const { open, tabs, activeTabId } = controller.state;
  const [viewportWidth, setViewportWidth] = useState<number | null>(null);
  const [internalFullscreen, setInternalFullscreen] = useState(false);
  const [resizing, setResizing] = useState(false);
  const isFullscreen = fullscreen ?? internalFullscreen;
  const setFullscreen = (value: boolean) => {
    if (onFullscreenChange) onFullscreenChange(value);
    else setInternalFullscreen(value);
  };

  useEffect(() => {
    const update = () => setViewportWidth(window.innerWidth);
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  useEffect(() => {
    if (!open && isFullscreen) onFullscreenChange?.(false);
  }, [open, isFullscreen, onFullscreenChange]);

  const resolvedViewportWidth = viewportWidth ?? (typeof window === 'undefined' ? 1024 : window.innerWidth);
  const actualLeftSidebarWidth = chatListOpen ? LEFT_SIDEBAR_WIDTH : 0;
  const fullscreenWidth = Math.max(0, resolvedViewportWidth - actualLeftSidebarWidth);
  const maxWidth = isFullscreen
    ? fullscreenWidth
    : Math.max(0, resolvedViewportWidth - actualLeftSidebarWidth - CONVERSATION_MIN_WIDTH - WORKSPACE_GAP);
  const overlay = !isFullscreen && maxWidth < WORKSPACE_LIMITS.minWidth;
  const availableWidth = isFullscreen
    ? fullscreenWidth
    : overlay ? Math.max(0, resolvedViewportWidth - WORKSPACE_GAP) : maxWidth;
  const normalWidth = Math.min(controller.state.width, availableWidth);
  const displayWidth = isFullscreen ? availableWidth : normalWidth;
  const directory = resolveSessionDirectory(workingDirectory, workspaceDirectory);

  const setClampedWidth = (width: number) => {
    controller.setWidth(Math.min(maxWidth, Math.max(WORKSPACE_LIMITS.minWidth, width)));
  };

  const handleResize = (delta: number) => {
    setClampedWidth(controller.state.width - delta);
  };

  const handleResizeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isFullscreen || overlay) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const direction = event.key === 'ArrowLeft' ? 1 : -1;
    setClampedWidth(controller.state.width + direction * KEYBOARD_RESIZE_STEP);
  };

  return (
    <aside
      aria-label={t('workspace.title')}
      aria-hidden={!open}
      inert={!open}
      className={cn(
        'relative flex h-full min-h-0 shrink-0 flex-col overflow-hidden bg-background',
        !resizing && 'transition-[width,opacity] duration-200 ease-out motion-reduce:transition-none',
        open && 'border-l border-border/40',
        overlay && 'inset-y-0 right-0 z-40 shadow-xl',
      )}
      style={{
        width: open ? displayWidth : 0,
        opacity: open ? 1 : 0,
        maxWidth: availableWidth,
        position: overlay ? 'fixed' : undefined,
      }}
    >
      <div className="flex shrink-0 items-center">
        <div className="min-w-0 flex-1">
          <WorkspaceTabBar
            controller={controller}
            fullscreen={isFullscreen}
            onToggleFullscreen={() => setFullscreen(!isFullscreen)}
            onCollapse={() => {
              setFullscreen(false);
              controller.closeWorkspace();
            }}
          />
        </div>
        {open ? <WindowControls /> : null}
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col">
          {tabs.length === 0 ? (
            <WorkspaceLauncher controller={controller} terminalAvailable={controller.terminalAvailable} />
          ) : tabs.map(tab => {
            const active = tab.id === activeTabId;
            return (
              <div
                key={tab.id}
                role="tabpanel"
                id={`workspace-panel-${tab.id}`}
                aria-labelledby={`workspace-tab-${tab.id}`}
                hidden={!active}
                aria-hidden={!active}
                inert={!active}
                className={cn('min-h-0 flex-1 flex-col', active ? 'flex' : 'hidden')}
              >
                {tab.kind === 'browser' ? (
                  <BrowserWorkspaceTab />
                ) : tab.kind === 'file' ? (
                  <FileWorkspaceTab
                    tab={tab}
                    controller={controller}
                    active={active && open}
                    maxWidth={displayWidth}
                    resizing={resizing}
                  />
                ) : (
                  <TerminalWorkspaceTab
                    tab={tab}
                    active={active && open}
                    workspaceOpen={open}
                    cwd={directory}
                    sessionId={sessionId}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>

      <WorkspaceSharedPanels controller={controller} />

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t('workspace.resize')}
        aria-valuemin={WORKSPACE_LIMITS.minWidth}
        aria-valuemax={Math.round(maxWidth)}
        aria-valuenow={Math.round(normalWidth)}
        tabIndex={open && !isFullscreen && !overlay ? 0 : -1}
        className="absolute inset-y-0 left-0 flex"
        onKeyDown={handleResizeKeyDown}
        hidden={isFullscreen || overlay}
      >
        <ResizeHandle
          side="left"
          onResize={handleResize}
          onResizeStart={() => setResizing(true)}
          onResizeEnd={() => setResizing(false)}
        />
      </div>
    </aside>
  );
}
