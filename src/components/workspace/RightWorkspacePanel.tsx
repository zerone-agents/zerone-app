'use client';

import { useEffect, useState, type KeyboardEvent } from 'react';
import { Terminal } from '@/components/ui/icon';
import { WindowControls } from '@/components/layout/WindowControls';
import { ResizeHandle } from '@/components/layout/ResizeHandle';
import { WorkspaceTabBar } from './WorkspaceTabBar';
import { WorkspaceLauncher } from './WorkspaceLauncher';
import { BrowserWorkspaceTab } from './BrowserWorkspaceTab';
import { FileWorkspaceTab } from './FileWorkspaceTab';
import { WorkspaceSharedPanels } from './WorkspaceSharedPanels';
import { useTranslation } from '@/hooks/useTranslation';
import { usePanel } from '@/hooks/usePanel';
import { translate, type TranslationKey } from '@/i18n';
import { WORKSPACE_LIMITS } from '@/lib/workspace/types';
import { cn } from '@/lib/utils';

const CONVERSATION_MIN_WIDTH = 320;
const WORKSPACE_GAP = 24;
const LEFT_SIDEBAR_WIDTH = 240;
const KEYBOARD_RESIZE_STEP = 16;

function WorkspaceTabPlaceholder({ kind }: { kind: 'terminal' }) {
  const { locale } = useTranslation();
  const t = (key: TranslationKey) => translate(locale, key);

  return (
    <section
      aria-label={t('workspace.terminal')}
      data-workspace-tab-placeholder={kind}
      className="flex h-full min-h-0 flex-1 items-center justify-center p-6"
    >
      <Terminal size={24} className="text-muted-foreground/50" aria-hidden="true" />
    </section>
  );
}

export function RightWorkspacePanel() {
  const { rightWorkspace: controller, chatListOpen } = usePanel();
  const { locale } = useTranslation();
  const t = (key: TranslationKey) => translate(locale, key);
  const [viewportWidth, setViewportWidth] = useState<number | null>(null);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    const update = () => setViewportWidth(window.innerWidth);
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  const resolvedViewportWidth = viewportWidth ?? (typeof window === 'undefined' ? 1024 : window.innerWidth);
  const actualLeftSidebarWidth = chatListOpen ? LEFT_SIDEBAR_WIDTH : 0;
  const maxWidth = Math.max(0, resolvedViewportWidth - actualLeftSidebarWidth - CONVERSATION_MIN_WIDTH - WORKSPACE_GAP);
  const overlay = maxWidth < WORKSPACE_LIMITS.minWidth;
  const availableWidth = overlay ? Math.max(0, resolvedViewportWidth - WORKSPACE_GAP) : maxWidth;
  const normalWidth = Math.min(controller.state.width, availableWidth);
  const displayWidth = fullscreen ? availableWidth : normalWidth;
  const { open, tabs, activeTabId } = controller.state;

  const setClampedWidth = (width: number) => {
    controller.setWidth(Math.min(maxWidth, Math.max(WORKSPACE_LIMITS.minWidth, width)));
  };

  const handleResize = (delta: number) => {
    setClampedWidth(controller.state.width - delta);
  };

  const handleResizeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (fullscreen || overlay) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const direction = event.key === 'ArrowLeft' ? 1 : -1;
    setClampedWidth(controller.state.width + direction * KEYBOARD_RESIZE_STEP);
  };

  return (
    <aside
      aria-label={t('workspace.title')}
      hidden={!open}
      className={cn(
        'relative flex h-full min-h-0 shrink-0 flex-col overflow-hidden border-l border-border/40 bg-background',
        overlay && 'inset-y-0 right-0 z-40 shadow-xl',
      )}
      style={{
        width: open ? displayWidth : 0,
        maxWidth: overlay ? 'calc(100vw - 24px)' : maxWidth,
        position: overlay ? 'fixed' : undefined,
      }}
    >
      <div className="flex shrink-0 items-center">
        <div className="min-w-0 flex-1">
          <WorkspaceTabBar
            controller={controller}
            fullscreen={fullscreen}
            onToggleFullscreen={() => setFullscreen(value => !value)}
            onCollapse={controller.closeWorkspace}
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
                  />
                ) : (
                  <WorkspaceTabPlaceholder kind={tab.kind} />
                )}
              </div>
            );
          })}
        </div>

        <WorkspaceSharedPanels controller={controller} />
      </div>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t('workspace.resize')}
        aria-valuemin={WORKSPACE_LIMITS.minWidth}
        aria-valuemax={Math.round(maxWidth)}
        aria-valuenow={Math.round(normalWidth)}
        tabIndex={open && !fullscreen && !overlay ? 0 : -1}
        className="absolute inset-y-0 left-0 flex"
        onKeyDown={handleResizeKeyDown}
        hidden={fullscreen || overlay}
      >
        <ResizeHandle side="left" onResize={handleResize} />
      </div>
    </aside>
  );
}
