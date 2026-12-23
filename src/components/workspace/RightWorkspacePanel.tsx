'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ResizeHandle } from '@/components/layout/ResizeHandle';
import { WorkspaceTabBar } from './WorkspaceTabBar';
import { WorkspaceLauncher } from './WorkspaceLauncher';
import { WorkspaceTabRenderer } from './WorkspaceTabRenderer';
import { WorkspaceSharedPanels } from './WorkspaceSharedPanels';
import { useTranslation } from '@/hooks/useTranslation';
import { usePanel } from '@/hooks/usePanel';
import { useWorkspaceGit } from '@/hooks/useWorkspaceGit';
import { translate, type TranslationKey } from '@/i18n';
import { resolveSessionDirectory } from '@/lib/session-directory';
import { WORKSPACE_LIMITS } from '@/lib/workspace/types';
import { cn } from '@/lib/utils';

const WORKSPACE_GAP = 24;
const LEFT_SIDEBAR_WIDTH = 240;
const KEYBOARD_RESIZE_STEP = 16;

interface RightWorkspacePanelProps {
  fullscreen?: boolean;
  onFullscreenChange?: (fullscreen: boolean) => void;
  onGridContributionChange?: (width: number) => void;
}

export function RightWorkspacePanel({
  fullscreen,
  onFullscreenChange,
  onGridContributionChange,
}: RightWorkspacePanelProps) {
  const {
    rightWorkspace: controller,
    chatListOpen,
    workingDirectory,
    workspaceDirectory,
    sessionId,
  } = usePanel();
  const { locale } = useTranslation();
  const t = (key: TranslationKey) => translate(locale, key);
  const { open, tabs: savedTabs, activeTabId: savedActiveId } = controller.state;
  const directory = resolveSessionDirectory(workingDirectory, workspaceDirectory);
  const diffsTab = savedTabs.find(tab => tab.kind === 'diffs');
  const reviewing = diffsTab?.id === savedActiveId;
  const git = useWorkspaceGit(sessionId, directory, open, reviewing);
  const gitAvailable = git?.isRepo === true;
  // A restored tab must pass the same directory check as the launcher and + menu.
  const tabs = diffsTab && !gitAvailable ? savedTabs.filter(tab => tab.kind !== 'diffs') : savedTabs;
  const checkingDiffs = reviewing && !!directory && git?.isRepo == null;
  // Filtering out diffs must never activate a background terminal. Only the
  // controller picks a replacement after a confirmed non-repository closes it.
  const activeTab = tabs.find(tab => tab.id === savedActiveId);
  const activeTabId = activeTab?.id ?? null;
  const [viewportWidth, setViewportWidth] = useState<number | null>(null);
  const [internalFullscreen, setInternalFullscreen] = useState(false);
  const [resizing, setResizing] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  const separatorRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ sessionId: string; initialWidth: number; rawWidth: number } | null>(null);
  const isFullscreen = fullscreen ?? internalFullscreen;
  const setFullscreen = (value: boolean) => {
    if (onFullscreenChange) onFullscreenChange(value);
    else setInternalFullscreen(value);
  };

  const actualLeftSidebarWidth = chatListOpen ? LEFT_SIDEBAR_WIDTH : 0;
  const reservedWidth = actualLeftSidebarWidth + WORKSPACE_LIMITS.conversationMinWidth + WORKSPACE_GAP;
  useEffect(() => {
    let width = window.innerWidth;
    // A mode change cancels the previous listener's pending idle update.
    const syncFrame = window.requestAnimationFrame(() => setViewportWidth(width));
    const panel = panelRef.current;
    const overlayThreshold = reservedWidth + WORKSPACE_LIMITS.minWidth;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      if (width === window.innerWidth) return;
      const wasOverlay = width < overlayThreshold;
      width = window.innerWidth;
      panel?.setAttribute('data-window-resizing', '');
      // CSS owns both column caps. Only re-render tabs for a layout mode change
      // or to sync separator limits after the native window drag finishes.
      if (wasOverlay !== (width < overlayThreshold) || width < overlayThreshold || isFullscreen) {
        setViewportWidth(width);
      }
      clearTimeout(idle);
      idle = setTimeout(() => {
        panel?.removeAttribute('data-window-resizing');
        setViewportWidth(width);
      }, 120);
    };
    window.addEventListener('resize', update);
    return () => {
      window.cancelAnimationFrame(syncFrame);
      window.removeEventListener('resize', update);
      panel?.removeAttribute('data-window-resizing');
      clearTimeout(idle);
    };
  }, [reservedWidth, isFullscreen]);

  useEffect(() => {
    if (!open && isFullscreen) onFullscreenChange?.(false);
  }, [open, isFullscreen, onFullscreenChange]);

  useEffect(() => {
    if (!open || !diffsTab || git?.isRepo !== false || controller.sessionId !== sessionId) return;
    // Only discard a saved tab after a definitive negative check. Keep the launcher
    // open if this was the only tab, just as for an empty workspace.
    if (controller.requestCloseTab(diffsTab.id) && savedTabs.length === 1) controller.openWorkspace();
  }, [controller, diffsTab, git?.isRepo, open, savedTabs.length, sessionId]);

  const resolvedViewportWidth = viewportWidth ?? (typeof window === 'undefined' ? 1024 : window.innerWidth);
  const fullscreenWidth = Math.max(0, resolvedViewportWidth - actualLeftSidebarWidth);
  const maxWidth = isFullscreen
    ? fullscreenWidth
    : Math.max(0, resolvedViewportWidth - reservedWidth);
  const overlay = !isFullscreen && maxWidth < WORKSPACE_LIMITS.minWidth;
  const availableWidth = isFullscreen
    ? fullscreenWidth
    : overlay ? Math.max(0, resolvedViewportWidth - WORKSPACE_GAP) : maxWidth;
  const normalWidth = Math.min(controller.state.width, availableWidth);
  const displayWidth = isFullscreen ? availableWidth : normalWidth;
  // Keep the preferred width stable. The CSS cap responds in the same layout pass
  // in both directions, without waiting for the window resize event.
  const preferredWidth = isFullscreen || overlay ? displayWidth : controller.state.width;

  useEffect(() => {
    if (!onGridContributionChange) return;
    const element = panelRef.current;
    if (!element) return;
    const report = () => onGridContributionChange(overlay ? 0 : element.getBoundingClientRect().width);
    report();
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => observer.disconnect();
  }, [onGridContributionChange, overlay, isFullscreen]);

  const clampWidth = (width: number) => Math.min(maxWidth, Math.max(WORKSPACE_LIMITS.minWidth, width));

  // The grid follows the aside's width directly. Updating the controller on
  // every move would also render the chat and save a session snapshot.
  const startResize = () => {
    dragRef.current = { sessionId: controller.sessionId, initialWidth: normalWidth, rawWidth: normalWidth };
    setResizing(true);
  };

  const handleResize = (delta: number) => {
    const drag = dragRef.current;
    if (!drag || !panelRef.current || !open || overlay || isFullscreen || drag.sessionId !== controller.sessionId) return;
    drag.rawWidth -= delta;
    const width = clampWidth(drag.rawWidth);
    panelRef.current.style.width = `${width}px`;
    separatorRef.current?.setAttribute('aria-valuenow', String(Math.round(width)));
  };

  const endResize = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    setResizing(false);
    if (!drag || !open || overlay || isFullscreen || drag.sessionId !== controller.sessionId) {
      if (panelRef.current) panelRef.current.style.width = `${open ? preferredWidth : 0}px`;
      separatorRef.current?.setAttribute('aria-valuenow', String(Math.round(normalWidth)));
      return;
    }
    const width = clampWidth(drag.rawWidth);
    if (width !== drag.initialWidth) controller.setWidth(width);
    else if (panelRef.current) panelRef.current.style.width = `${preferredWidth}px`;
  };

  const handleResizeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isFullscreen || overlay) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const direction = event.key === 'ArrowLeft' ? 1 : -1;
    controller.setWidth(clampWidth(normalWidth + direction * KEYBOARD_RESIZE_STEP));
  };

  return (
    <aside
      ref={panelRef}
      aria-label={t('workspace.title')}
      aria-hidden={!open}
      inert={!open}
      className={cn(
        'relative flex h-full min-h-0 shrink-0 flex-col overflow-hidden bg-background',
        !resizing && 'transition-[width,max-width,opacity] duration-200 ease-out motion-reduce:transition-none data-[window-resizing]:transition-none',
        open && 'border-l border-border/40',
        overlay && 'inset-y-0 right-0 z-40 shadow-xl',
      )}
      style={{
        width: open ? preferredWidth : 0,
        opacity: open ? 1 : 0,
        maxWidth: !isFullscreen && !overlay
          ? `calc(100vw - ${reservedWidth}px)`
          : availableWidth,
        position: overlay ? 'fixed' : undefined,
      }}
    >
      <WorkspaceTabBar
        controller={controller}
        visibleTabs={{ tabs, activeTabId }}
        gitAvailable={gitAvailable}
        fullscreen={isFullscreen}
        onToggleFullscreen={() => setFullscreen(!isFullscreen)}
      />

      <div className="flex min-h-0 flex-1 flex-col">
        {checkingDiffs && (
          <p role="status" className="p-3 text-sm text-muted-foreground">
            {t(git?.isRepo === null ? 'git.probeFailed' : 'git.loading')}
          </p>
        )}
        {!activeTab && !checkingDiffs && (
          <WorkspaceLauncher controller={controller} gitAvailable={gitAvailable} />
        )}
        {tabs.map(tab => {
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
              <WorkspaceTabRenderer
                tab={tab}
                controller={controller}
                active={active && open}
                workspaceOpen={open}
                maxWidth={displayWidth}
                resizing={resizing}
                cwd={directory}
                gitStatus={git?.status ?? null}
                sessionId={sessionId}
              />
            </div>
          );
        })}
      </div>

      <WorkspaceSharedPanels active={activeTab} />

      <div
        ref={separatorRef}
        role="separator"
        aria-orientation="vertical"
        aria-label={t('workspace.resize')}
        aria-valuemin={WORKSPACE_LIMITS.minWidth}
        aria-valuemax={Math.round(maxWidth)}
        aria-valuenow={Math.round(normalWidth)}
        tabIndex={open && !isFullscreen && !overlay ? 0 : -1}
        className="absolute inset-y-0 left-0 z-40 flex"
        onKeyDown={handleResizeKeyDown}
        hidden={isFullscreen || overlay}
      >
        <ResizeHandle
          side="left"
          onResize={handleResize}
          onResizeStart={startResize}
          onResizeEnd={endResize}
        />
      </div>
    </aside>
  );
}
