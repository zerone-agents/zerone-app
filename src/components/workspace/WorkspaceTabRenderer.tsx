'use client';

import type { RightWorkspaceController } from '@/hooks/useRightWorkspace';
import { assertNeverWorkspaceTab } from '@/lib/workspace/tab-registry';
import type { WorkspaceTab } from '@/lib/workspace/types';
import { BrowserWorkspaceTab } from './BrowserWorkspaceTab';
import { FileWorkspaceTab } from './FileWorkspaceTab';
import { TerminalWorkspaceTab } from './TerminalWorkspaceTab';

export interface WorkspaceTabRendererProps {
  tab: WorkspaceTab;
  controller: RightWorkspaceController;
  active: boolean;
  workspaceOpen: boolean;
  maxWidth: number;
  resizing: boolean;
  cwd: string;
  sessionId: string;
}

/** Exhaustive Tab-kind render seam; adding a kind requires a new case. */
export function WorkspaceTabRenderer({
  tab,
  controller,
  active,
  workspaceOpen,
  maxWidth,
  resizing,
  cwd,
  sessionId,
}: WorkspaceTabRendererProps) {
  switch (tab.kind) {
    case 'file':
      return (
        <FileWorkspaceTab
          tab={tab}
          controller={controller}
          active={active}
          maxWidth={maxWidth}
          resizing={resizing}
        />
      );
    case 'browser':
      return <BrowserWorkspaceTab />;
    case 'terminal':
      return (
        <TerminalWorkspaceTab
          tab={tab}
          active={active}
          workspaceOpen={workspaceOpen}
          cwd={cwd}
          sessionId={sessionId}
        />
      );
    default:
      return assertNeverWorkspaceTab(tab);
  }
}
