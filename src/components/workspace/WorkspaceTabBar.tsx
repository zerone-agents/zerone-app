'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { ArrowsInSimple, ArrowsOutSimple, Plus, X } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { usePanel } from '@/hooks/usePanel';
import { useTranslation } from '@/hooks/useTranslation';
import type { RightWorkspaceController } from '@/hooks/useRightWorkspace';
import { translate, type TranslationKey } from '@/i18n';
import { workspaceTabLabel } from '@/lib/workspace/tab-registry';
import type { WorkspaceState } from '@/lib/workspace/types';
import { cn } from '@/lib/utils';
import { buildWorkspaceTabEntries } from './workspace-tab-entries';

const COLLAPSED_SIDEBAR_CONTROLS_WIDTH = 80;
const COLLAPSED_SIDEBAR_CONTROLS_WIDTH_MAC = 154;
const TAB_FADE_WIDTH = 24;

function revealTab(list: HTMLElement, tab: HTMLElement) {
  if (!list.clientWidth || list.scrollWidth <= list.clientWidth) return;
  const viewport = list.getBoundingClientRect();
  const item = tab.getBoundingClientRect();
  // Keep the close button clear of the fade without moving focus out of the page.
  const inset = Math.min(TAB_FADE_WIDTH, Math.max(0, (viewport.width - item.width) / 2));
  const right = item.right - viewport.right + inset;
  const left = item.left - viewport.left - inset;
  if (right > 0) list.scrollLeft += right;
  else if (left < 0) list.scrollLeft += left;
}

interface WorkspaceTabBarProps {
  controller: RightWorkspaceController;
  visibleTabs?: Pick<WorkspaceState, 'tabs' | 'activeTabId'>;
  gitAvailable?: boolean;
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
}

export function WorkspaceTabBar({
  controller,
  visibleTabs = controller.state,
  gitAvailable = false,
  fullscreen,
  onToggleFullscreen,
}: WorkspaceTabBarProps) {
  const { workingDirectory, chatListOpen } = usePanel();
  const [isMac] = useState(() => {
    if (typeof window === 'undefined') return false;
    return (window as unknown as { electronAPI?: { versions?: { platform?: string } } })
      .electronAPI?.versions?.platform === 'darwin';
  });
  const { locale } = useTranslation();
  const t = (key: TranslationKey, params?: Record<string, string | number>) => translate(locale, key, params);
  const [menuOpen, setMenuOpen] = useState(false);
  const [internalFullscreen, setInternalFullscreen] = useState(false);
  const isFullscreen = fullscreen ?? internalFullscreen;
  const collapsedControlsInset = isFullscreen && !chatListOpen
    ? isMac ? COLLAPSED_SIDEBAR_CONTROLS_WIDTH_MAC : COLLAPSED_SIDEBAR_CONTROLS_WIDTH
    : undefined;
  const tabRefs = useRef(new Map<string, HTMLDivElement>());
  const tabViewportRef = useRef<HTMLDivElement>(null);
  const tabListRef = useRef<HTMLDivElement>(null);
  const [scrollState, setScrollState] = useState({ left: false, right: false });
  const focusAfterActivationRef = useRef(false);
  const { tabs, activeTabId } = visibleTabs;
  // Title updates replace the tabs array but leave the observed elements intact.
  const tabOrder = JSON.stringify(tabs.map(tab => tab.id));

  const updateScrollState = useCallback(() => {
    const element = tabListRef.current;
    if (!element) return;
    const left = element.scrollLeft > 1;
    const right = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
    setScrollState(current => (
      current.left === left && current.right === right ? current : { left, right }
    ));
  }, []);

  useLayoutEffect(() => {
    const element = tabListRef.current;
    const viewport = tabViewportRef.current;
    if (!element || !viewport) return;
    const active = activeTabId && tabRefs.current.get(activeTabId);
    let lastRevealOffset = element.scrollLeft;
    let followActive = true;
    const onScroll = () => {
      // A shrinking title can clamp the offset, even all the way to zero.
      // Preserve the user's previous intent across that automatic adjustment.
      const maxOffset = Math.max(0, element.scrollWidth - element.clientWidth);
      const expectedOffset = Math.min(lastRevealOffset, maxOffset);
      if (Math.abs(element.scrollLeft - lastRevealOffset) <= 1) followActive = true;
      else if (Math.abs(element.scrollLeft - expectedOffset) > 1) followActive = false;
      updateScrollState();
    };
    const observer = new ResizeObserver(entries => {
      if (entries.some(entry => entry.target === viewport || entry.target === active)) followActive = true;
      if (active && followActive) {
        revealTab(element, active);
        lastRevealOffset = element.scrollLeft;
      }
      updateScrollState();
    });
    // Only the outer viewport measures available space. The list itself can
    // shrink to fit its titles when there is no overflow.
    observer.observe(viewport);
    for (const tab of tabRefs.current.values()) observer.observe(tab);
    element.addEventListener('scroll', onScroll);
    return () => {
      element.removeEventListener('scroll', onScroll);
      observer.disconnect();
    };
  }, [tabOrder, activeTabId, updateScrollState]);

  const tabMask = scrollState.left || scrollState.right
    ? `linear-gradient(to right, ${scrollState.left ? 'transparent' : 'black'} 0, black ${TAB_FADE_WIDTH}px, black calc(100% - ${TAB_FADE_WIDTH}px), ${scrollState.right ? 'transparent' : 'black'} 100%)`
    : undefined;

  useEffect(() => {
    if (!focusAfterActivationRef.current) return;
    focusAfterActivationRef.current = false;
    if (activeTabId) tabRefs.current.get(activeTabId)?.focus();
  }, [activeTabId]);

  const labels = tabs.map(tab => workspaceTabLabel(tab, {
    file: t('workspace.files'),
    diffs: t('workspace.diffs'),
    memory: t('workspace.memory'),
    browser: number => t('workspace.browserNumbered', { n: number }),
    terminal: number => t('workspace.terminalNumbered', { n: number }),
    diff: name => t('workspace.diffTitle', { name }),
  }));
  const tabEntries = buildWorkspaceTabEntries({ controller, workingDirectory, gitAvailable });

  const activateAt = (index: number) => {
    const tab = tabs[index];
    if (!tab) return;
    controller.activateTab(tab.id);
    tabRefs.current.get(tab.id)?.focus();
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>, index: number) => {
    let nextIndex: number;
    switch (event.key) {
      case 'Enter':
      case ' ':
        if (event.target !== event.currentTarget) return;
        nextIndex = index;
        break;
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

  const closeTab = (tabId: string) => {
    if (tabId === activeTabId) focusAfterActivationRef.current = true;
    if (!controller.requestCloseTab(tabId)) focusAfterActivationRef.current = false;
  };

  const toggleFullscreen = () => {
    if (onToggleFullscreen) onToggleFullscreen();
    else setInternalFullscreen(value => !value);
  };

  return (
    <div
      data-workspace-tab-bar
      className="flex h-11 min-w-0 shrink-0 items-center gap-1 border-b border-border/40 bg-sidebar/40 pl-1.5 pr-[var(--workspace-controls-width,2.5rem)] transition-[padding-left] duration-200 ease-out motion-reduce:transition-none"
      style={{ paddingLeft: collapsedControlsInset, WebkitAppRegion: 'drag' } as CSSProperties}
    >
      <div ref={tabViewportRef} className="flex min-w-0 flex-1 self-stretch items-center">
        <div
          ref={tabListRef}
          role="tablist"
          aria-label={t('workspace.title')}
          className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
          style={{ maskImage: tabMask, WebkitMaskImage: tabMask, WebkitAppRegion: 'no-drag' } as CSSProperties}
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
              style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
              id={`workspace-tab-${tab.id}`}
              aria-selected={active}
              aria-controls={`workspace-panel-${tab.id}`}
              tabIndex={active || (activeTabId === null && index === 0) ? 0 : -1}
              onClick={() => controller.activateTab(tab.id)}
              onKeyDown={event => handleTabKeyDown(event, index)}
              className={cn(
                'group flex h-8 min-w-0 max-w-[min(12rem,100%)] shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50',
                active
                  ? 'border-border bg-background text-foreground shadow-sm'
                  : 'border-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground',
              )}
            >
              <span className="truncate" title={tab.kind === 'browser' ? tab.state.pageTitle : undefined}>{label}</span>
              <button
                type="button"
                aria-label={t('workspace.closeTab', { title: label })}
                onClick={event => {
                  event.stopPropagation();
                  closeTab(tab.id);
                }}
                className="ml-0.5 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <X size={12} />
              </button>
            </div>
          );
        })}
        </div>
        <div
          data-workspace-tab-drag-spacer
          aria-hidden
          className="min-w-0 flex-1 self-stretch"
        />
      </div>

      <div
        data-workspace-tab-actions
        className="flex shrink-0 items-center gap-0.5"
        style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
      >
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant={menuOpen ? 'secondary' : 'ghost'}
              size="icon-sm"
              aria-label={t('workspace.newTab')}
            >
              <Plus size={16} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            {tabEntries.map(entry => {
              const Icon = entry.icon;
              return (
                <DropdownMenuItem
                  key={entry.key}
                  className="cursor-pointer"
                  onSelect={entry.onSelect}
                >
                  <Icon size={14} /> {t(entry.label)}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t(isFullscreen ? 'workspace.restore' : 'workspace.fullscreen')}
          onClick={toggleFullscreen}
        >
          {fullscreen ? <ArrowsInSimple size={16} /> : <ArrowsOutSimple size={16} />}
        </Button>
      </div>
    </div>
  );
}
