'use client';

import { useState, type ReactNode } from 'react';
import { useSelectedLayoutSegment } from 'next/navigation';
import { RightWorkspacePanel } from '@/components/workspace/RightWorkspacePanel';

/** The /chat layout survives changes to [id], keeping directory panels mounted. */
export function ChatSessionShell({ children }: { children: ReactNode }) {
  const segment = useSelectedLayoutSegment();
  const isSession = segment !== null;
  const [workspaceFullscreen, setWorkspaceFullscreen] = useState(false);

  if (!isSession) return children;

  return (
    <div
      className="grid h-full min-h-0 rounded-xl overflow-hidden border border-border/30 bg-background"
      style={{
        gridTemplateColumns: workspaceFullscreen ? 'minmax(0, 1fr)' : 'minmax(320px, 1fr) auto',
        gridTemplateRows: 'auto minmax(0, 1fr)',
      }}
    >
      <div style={{ display: workspaceFullscreen ? 'none' : 'contents' }}>{children}</div>
      <div
        className={`row-start-1 row-end-3 flex min-h-0 justify-end overflow-hidden ${workspaceFullscreen ? 'col-start-1' : 'col-start-2'}`}
      >
        <RightWorkspacePanel
          fullscreen={workspaceFullscreen}
          onFullscreenChange={setWorkspaceFullscreen}
        />
      </div>
    </div>
  );
}
