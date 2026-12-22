'use client';

import { useLayoutEffect, useRef, type CSSProperties } from 'react';
import { WindowControls } from '@/components/layout/WindowControls';
import { Button } from '@/components/ui/button';
import { SidebarSimple } from '@/components/ui/icon';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useClientPlatform } from '@/hooks/useClientPlatform';
import { usePanel } from '@/hooks/usePanel';
import { useTranslation } from '@/hooks/useTranslation';

interface WorkspaceHeaderControlsProps {
  sessionId: string;
  onCollapse: () => void;
}

export function WorkspaceHeaderControls({ sessionId, onCollapse }: WorkspaceHeaderControlsProps) {
  const { rightWorkspace } = usePanel();
  const { t } = useTranslation();
  const { isMac } = useClientPlatform();
  const controlsRef = useRef<HTMLDivElement>(null);
  const open = rightWorkspace.state.open;
  const label = t(open ? 'workspace.collapse' : 'workspace.title');

  // Both toolbars reserve the same space, including native buttons on Windows.
  useLayoutEffect(() => {
    const controls = controlsRef.current;
    const shell = controls?.parentElement;
    if (!controls || !shell) return;
    const measure = () => shell.style.setProperty('--workspace-controls-width', `${controls.offsetWidth}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(controls);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={controlsRef}
      data-workspace-header-controls
      className="absolute right-0 top-0 z-50 flex h-11 items-center gap-0.5 pb-px pl-0.5 pr-1.5"
      style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            aria-expanded={open}
            disabled={rightWorkspace.sessionId !== sessionId}
            className="text-muted-foreground transition-colors hover:text-foreground aria-expanded:bg-primary/10 aria-expanded:text-primary aria-expanded:hover:bg-primary/15 aria-expanded:hover:text-primary"
            onClick={() => {
              if (open) onCollapse();
              rightWorkspace.toggleWorkspace();
            }}
          >
            <SidebarSimple size={16} weight={open ? 'duotone' : 'regular'} aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="flex items-center gap-2">
          <span>{label}</span>
          <span className="text-muted-foreground">{isMac ? '⌘T' : 'Ctrl+T'}</span>
        </TooltipContent>
      </Tooltip>
      <WindowControls />
    </div>
  );
}
