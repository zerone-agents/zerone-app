'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useSelectedLayoutSegment } from 'next/navigation';
import { RightWorkspacePanel } from '@/components/workspace/RightWorkspacePanel';
import { WorkspaceHeaderControls } from '@/components/workspace/WorkspaceHeaderControls';
import { ConversationVisibilityProvider } from './conversation-visibility';
import { WORKSPACE_LIMITS } from '@/lib/workspace/types';
import { cn } from '@/lib/utils';

type ConversationPhase = 'hidden' | 'restoring' | 'visible';

/** The /chat layout survives changes to [id], keeping directory panels mounted. */
export function ChatSessionShell({ children }: { children: ReactNode }) {
  const segment = useSelectedLayoutSegment();
  const isSession = segment !== null;
  const [workspaceFullscreen, setWorkspaceFullscreen] = useState(false);
  const [conversationPhase, setConversationPhase] = useState<ConversationPhase>('visible');
  const [conversationOpacity, setConversationOpacity] = useState(1);
  const shellRef = useRef<HTMLDivElement>(null);
  const workspaceWidthRef = useRef(0);
  const conversationPhaseRef = useRef<ConversationPhase>('visible');
  const workspaceFullscreenRef = useRef(false);
  const committedWorkspaceFullscreenRef = useRef(false);
  const restoreGenerationRef = useRef(0);
  const animationFrameRef = useRef<number | null>(null);

  const maybeRevealConversation = useCallback(() => {
    if (workspaceFullscreenRef.current || conversationPhaseRef.current !== 'restoring') return;
    const containerWidth = shellRef.current?.clientWidth;
    if (containerWidth === undefined) return;
    const availableWidth = containerWidth - workspaceWidthRef.current;
    if (availableWidth < WORKSPACE_LIMITS.conversationMinWidth) return;

    conversationPhaseRef.current = 'visible';
    setConversationPhase('visible');
  }, []);

  const cancelRestoreAnimation = useCallback(() => {
    restoreGenerationRef.current += 1;
    if (animationFrameRef.current !== null) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
  }, []);

  const startRestoreAnimation = useCallback(() => {
    cancelRestoreAnimation();
    const generation = restoreGenerationRef.current;
    setConversationOpacity(0);
    animationFrameRef.current = requestAnimationFrame(() => {
      if (restoreGenerationRef.current !== generation) return;
      animationFrameRef.current = requestAnimationFrame(() => {
        if (restoreGenerationRef.current !== generation) return;
        animationFrameRef.current = null;
        setConversationOpacity(1);
      });
    });
  }, [cancelRestoreAnimation]);

  const handleWorkspaceFullscreenChange = useCallback((nextFullscreen: boolean) => {
    const wasFullscreen = workspaceFullscreenRef.current;
    workspaceFullscreenRef.current = nextFullscreen;
    setWorkspaceFullscreen(nextFullscreen);

    if (nextFullscreen) {
      cancelRestoreAnimation();
      conversationPhaseRef.current = 'hidden';
      setConversationPhase('hidden');
      setConversationOpacity(0);
      return;
    }

    if (wasFullscreen) {
      conversationPhaseRef.current = 'restoring';
      setConversationPhase('restoring');
      if (!committedWorkspaceFullscreenRef.current) {
        setConversationOpacity(1);
      } else {
        startRestoreAnimation();
      }
      if (!committedWorkspaceFullscreenRef.current) maybeRevealConversation();
    }
  }, [cancelRestoreAnimation, maybeRevealConversation, startRestoreAnimation]);

  const handleWorkspaceWidthChange = useCallback((width: number) => {
    workspaceWidthRef.current = width;
    maybeRevealConversation();
  }, [maybeRevealConversation]);

  useLayoutEffect(() => {
    committedWorkspaceFullscreenRef.current = workspaceFullscreen;
  }, [workspaceFullscreen]);

  /* eslint-disable react-hooks/set-state-in-effect -- reset persisted shell state when leaving a session route */
  useLayoutEffect(() => {
    if (isSession) return;
    cancelRestoreAnimation();
    workspaceWidthRef.current = 0;
    const nextPhase = workspaceFullscreenRef.current ? 'hidden' : 'visible';
    conversationPhaseRef.current = nextPhase;
    setConversationPhase(nextPhase);
    setConversationOpacity(workspaceFullscreenRef.current ? 0 : 1);
  }, [cancelRestoreAnimation, isSession]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => () => cancelRestoreAnimation(), [cancelRestoreAnimation]);

  useEffect(() => {
    if (!isSession) return;
    const element = shellRef.current;
    if (!element) return;

    const measure = () => {
      maybeRevealConversation();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [isSession, maybeRevealConversation]);

  if (!isSession) return children;

  const conversationVisible = conversationPhase === 'visible';
  const conversationPresent = conversationPhase !== 'hidden';
  const conversationHidden = conversationPhase === 'hidden';
  const gridTemplateColumns = conversationHidden
    ? 'minmax(0, 1fr)'
    : conversationVisible
      ? `minmax(${WORKSPACE_LIMITS.conversationMinWidth}px, 1fr) auto`
      : 'minmax(0, 1fr) auto';

  return (
    <div
      ref={shellRef}
      data-chat-session-shell
      className="relative grid h-full min-h-0 rounded-xl overflow-hidden border border-border/30 bg-background"
      style={{
        gridTemplateColumns,
        gridTemplateRows: 'auto minmax(0, 1fr)',
      }}
    >
      <div
        data-conversation-pane
        data-conversation-visible={conversationVisible}
        aria-hidden={!conversationVisible}
        inert={!conversationVisible}
        className={cn(
          'col-start-1 row-start-1 row-end-3 min-h-0 min-w-0 transition-opacity duration-200 ease-linear motion-reduce:transition-none',
          conversationVisible ? 'overflow-visible' : 'overflow-hidden',
          conversationVisible && 'relative z-30',
          conversationHidden ? 'hidden' : 'grid',
        )}
        style={{ gridTemplateRows: 'auto minmax(0, 1fr)', opacity: conversationOpacity }}
      >
        <ConversationVisibilityProvider
          present={conversationPresent}
          interactive={conversationVisible}
        >
          {children}
        </ConversationVisibilityProvider>
      </div>
      <div
        data-workspace-slot
        className={cn(
          'row-start-1 row-end-3 flex min-h-0 justify-end overflow-hidden',
          conversationHidden ? 'col-start-1' : 'col-start-2',
        )}
      >
        <RightWorkspacePanel
          fullscreen={workspaceFullscreen}
          onFullscreenChange={handleWorkspaceFullscreenChange}
          onGridContributionChange={handleWorkspaceWidthChange}
        />
      </div>
      <WorkspaceHeaderControls sessionId={segment} onCollapse={() => handleWorkspaceFullscreenChange(false)} />
    </div>
  );
}
