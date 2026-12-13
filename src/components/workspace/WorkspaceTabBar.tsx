'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowsInSimple, File, Globe, Plus, SidebarSimple, Terminal, X } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/hooks/useTranslation';
import type { RightWorkspaceController } from '@/hooks/useRightWorkspace';
import { translate, type TranslationKey } from '@/i18n';
import { workspaceTabLabel } from '@/lib/workspace/path';
import type { WorkspaceTabKind } from '@/lib/workspace/types';
import { cn } from '@/lib/utils';

interface WorkspaceTabBarProps {
  controller: RightWorkspaceController;
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
  onCollapse?: () => void;
}

export function WorkspaceTabBar({
  controller,
  fullscreen,
  onToggleFullscreen,
  onCollapse,
}: WorkspaceTabBarProps) {
  const { locale } = useTranslation();
  const t = (key: TranslationKey, params?: Record<string, string | number>) => translate(locale, key, params);
  const [menuOpen, setMenuOpen] = useState(false);
  const [internalFullscreen, setInternalFullscreen] = useState(false);
  const isFullscreen = fullscreen ?? internalFullscreen;
  const tabRefs = useRef(new Map<string, HTMLDivElement>());
  const plusButtonRef = useRef<HTMLButtonElement>(null);
  const focusAfterActivationRef = useRef(false);
  const { tabs, activeTabId } = controller.state;

  useEffect(() => {
    if (!focusAfterActivationRef.current) return;
    focusAfterActivationRef.current = false;
    if (activeTabId) tabRefs.current.get(activeTabId)?.focus();
  }, [activeTabId]);

  const labels = tabs.map(tab => workspaceTabLabel(tab, {
    file: t('workspace.files'),
    browser: number => t('workspace.browserNumbered', { n: number }),
    terminal: number => t('workspace.terminalNumbered', { n: number }),
    diff: name => t('workspace.diffTitle', { name }),
  }));

  const activateAt = (index: number) => {
    const tab = tabs[index];
    if (!tab) return;
    controller.activateTab(tab.id);
    tabRefs.current.get(tab.id)?.focus();
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>, index: number) => {
    let nextIndex: number;
    switch (event.key) {
      case 'ArrowRight':
        nextIndex = (index + 1) % tabs.length;
        break;
      case 'ArrowLeft':
        nextIndex = (index - 1 + tabs.length) % tabs.length;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    activateAt(nextIndex);
  };

  const createTab = (kind: WorkspaceTabKind) => {
    controller.createTab(kind);
    setMenuOpen(false);
  };

  const closeTab = (tabId: string) => {
    if (tabId === activeTabId) focusAfterActivationRef.current = true;
    if (!controller.requestCloseTab(tabId)) focusAfterActivationRef.current = false;
  };

  const closeMenuAndFocusTrigger = () => {
    setMenuOpen(false);
    plusButtonRef.current?.focus();
  };

  const toggleFullscreen = () => {
    if (onToggleFullscreen) onToggleFullscreen();
    else setInternalFullscreen(value => !value);
  };

  return (
    <div className="flex h-11 min-w-0 shrink-0 items-center gap-1 border-b border-border/40 bg-sidebar/40 px-1.5">
      <div
        role="tablist"
        aria-label={t('workspace.title')}
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
      >
        {tabs.map((tab, index) => {
          const active = tab.id === activeTabId;
          const label = labels[index];
          return (
            <div
              key={tab.id}
              ref={element => {
                if (element) tabRefs.current.set(tab.id, element);
                else tabRefs.current.delete(tab.id);
              }}
              role="tab"
              id={`workspace-tab-${tab.id}`}
              aria-selected={active}
              aria-controls={`workspace-panel-${tab.id}`}
              tabIndex={active ? 0 : -1}
              onClick={() => controller.activateTab(tab.id)}
              onKeyDown={event => handleTabKeyDown(event, index)}
              className={cn(
                'group flex h-8 min-w-0 max-w-48 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50',
                active
                  ? 'border-border bg-background text-foreground shadow-sm'
                  : 'border-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground',
              )}
            >
              <span className="truncate">{label}</span>
              <button
                type="button"
                aria-label={t('workspace.closeTab', { title: label })}
                onClick={event => {
                  event.stopPropagation();
                  closeTab(tab.id);
                }}
                className="ml-0.5 flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 outline-none hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 group-hover:opacity-100 group-focus-within:opacity-100"
              >
                <X size={12} />
              </button>
            </div>
          );
        })}
      </div>

      <div className="relative flex shrink-0 items-center gap-0.5">
        <Button
          ref={plusButtonRef}
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t('workspace.newTab')}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(value => !value)}
          onKeyDown={event => {
            if (event.key === 'Escape') closeMenuAndFocusTrigger();
          }}
        >
          <Plus size={16} />
        </Button>
        {menuOpen ? (
          <div
            role="menu"
            aria-label={t('workspace.newTab')}
            className="absolute right-0 top-9 z-50 w-44 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
            onKeyDown={event => {
              if (event.key === 'Escape') closeMenuAndFocusTrigger();
            }}
          >
            <button type="button" role="menuitem" onClick={() => createTab('file')} className="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-xs hover:bg-accent">
              <File size={14} /> {t('workspace.files')}
            </button>
            <button type="button" role="menuitem" onClick={() => createTab('browser')} className="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-xs hover:bg-accent">
              <Globe size={14} /> {t('workspace.browser')}
            </button>
            {controller.terminalAvailable ? (
              <button type="button" role="menuitem" onClick={() => createTab('terminal')} className="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-xs hover:bg-accent">
                <Terminal size={14} /> {t('workspace.terminal')}
              </button>
            ) : null}
          </div>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t(isFullscreen ? 'workspace.restore' : 'workspace.fullscreen')}
          onClick={toggleFullscreen}
        >
          <ArrowsInSimple size={16} />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t('workspace.collapse')}
          onClick={onCollapse ?? controller.closeWorkspace}
        >
          <SidebarSimple size={16} />
        </Button>
      </div>
    </div>
  );
}
