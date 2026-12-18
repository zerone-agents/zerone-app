'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useSelectedLayoutSegment } from 'next/navigation';
import { RightWorkspacePanel } from '@/components/workspace/RightWorkspacePanel';
import { WORKSPACE_LIMITS } from '@/lib/workspace/types';
import { cn } from '@/lib/utils';

type ConversationPhase = 'hidden' | 'restoring' | 'visible';

/** The /chat layout survives changes to [id], keeping directory panels mounted. */
export function ChatSessionShell({ children }: { children: ReactNode }) {
  const segment = useSelectedLayoutSegment();
  const isSession = segment !== null;
  const [workspaceFullscreen, setWorkspaceFullscreen] = useState(false);
  const [conversationPhase, setConversationPhase] = useState<ConversationPhase>('visible');
  const shellRef = useRef<HTMLDivElement>(null);
  const containerWidthRef = useRef(0);
  const workspaceWidthRef = useRef(0);
  const conversationPhaseRef = useRef<ConversationPhase>('visible');
  const workspaceFullscreenRef = useRef(false);
  const committedWorkspaceFullscreenRef = useRef(false);

  const maybeRevealConversation = useCallback(() => {
    if (workspaceFullscreenRef.current || conversationPhaseRef.current !== 'restoring') return;
    const availableWidth = containerWidthRef.current - workspaceWidthRef.current;
    if (availableWidth < WORKSPACE_LIMITS.conversationMinWidth) return;

    conversationPhaseRef.current = 'visible';
    setConversationPhase('visible');
  }, []);

  const handleWorkspaceFullscreenChange = useCallback((nextFullscreen: boolean) => {
    const wasFullscreen = workspaceFullscreenRef.current;
    workspaceFullscreenRef.current = nextFullscreen;
    setWorkspaceFullscreen(nextFullscreen);

    if (nextFullscreen) {
      conversationPhaseRef.current = 'hidden';
      setConversationPhase('hidden');
      return;
    }

    if (wasFullscreen) {
      conversationPhaseRef.current = 'restoring';
      setConversationPhase('restoring');
      if (!committedWorkspaceFullscreenRef.current) maybeRevealConversation();
    }
  }, [maybeRevealConversation]);

  const handleWorkspaceWidthChange = useCallback((width: number) => {
    workspaceWidthRef.current = width;
    maybeRevealConversation();
  }, [maybeRevealConversation]);

  useLayoutEffect(() => {
    committedWorkspaceFullscreenRef.current = workspaceFullscreen;
  }, [workspaceFullscreen]);

  useEffect(() => {
    if (!isSession) return;
    const element = shellRef.current;
    if (!element) return;

    const measure = () => {
      containerWidthRef.current = element.clientWidth;
      maybeRevealConversation();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [isSession, maybeRevealConversation]);

  if (!isSession) return children;

  const conversationVisible = conversationPhase === 'visible';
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
      className="grid h-full min-h-0 rounded-xl overflow-hidden border border-border/30 bg-background"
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
          'col-start-1 row-start-1 row-end-3 min-h-0 min-w-0 overflow-hidden transition-opacity duration-200 ease-linear motion-reduce:transition-none',
          conversationHidden ? 'hidden' : 'grid',
        )}
        style={{ gridTemplateRows: 'auto minmax(0, 1fr)', opacity: conversationVisible ? 1 : 0 }}
      >
        {children}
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
          onActualWidthChange={handleWorkspaceWidthChange}
        />
      </div>
    </div>
  );
}