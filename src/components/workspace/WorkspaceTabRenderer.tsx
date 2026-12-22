'use client';

import type { RightWorkspaceController } from '@/hooks/useRightWorkspace';
import { assertNeverWorkspaceTab } from '@/lib/workspace/tab-registry';
import type { WorkspaceTab } from '@/lib/workspace/types';
import type { GitStatusResponse } from '@/types';
import { BrowserWorkspaceTab } from './BrowserWorkspaceTab';
import { DiffsWorkspaceTab } from './DiffsWorkspaceTab';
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
  gitStatus: GitStatusResponse | null;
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
  gitStatus,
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
    case 'diffs':
      return (
        <DiffsWorkspaceTab
          key={cwd}
          tab={tab}
          controller={controller}
          directory={cwd}
          status={gitStatus}
          active={active}
          maxWidth={maxWidth}
          resizing={resizing}
        />
      );
    case 'browser':
      return (
        <BrowserWorkspaceTab
          key={JSON.stringify([sessionId, cwd])}
          tab={tab}
          controller={controller}
          sessionId={sessionId}
          active={active && workspaceOpen && controller.sessionId === sessionId}
          directory={cwd}
        />
      );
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
