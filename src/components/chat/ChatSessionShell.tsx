'use client';

import type { ReactNode } from 'react';
import { useSelectedLayoutSegment } from 'next/navigation';
import { RightWorkspacePanel } from '@/components/workspace/RightWorkspacePanel';

/** The /chat layout survives changes to [id], keeping directory panels mounted. */
export function ChatSessionShell({ children }: { children: ReactNode }) {
  const segment = useSelectedLayoutSegment();
  const isSession = segment !== null;

  if (!isSession) return children;

  return (
    <div
      className="grid h-full min-h-0 rounded-xl overflow-hidden border border-border/30 bg-background"
      style={{ gridTemplateColumns: 'minmax(320px, 1fr) auto', gridTemplateRows: 'auto minmax(0, 1fr)' }}
    >
      {children}
      <div className="col-start-2 row-start-1 row-end-3 flex min-h-0 overflow-hidden">
        <RightWorkspacePanel />
      </div>
    </div>
  );
}
