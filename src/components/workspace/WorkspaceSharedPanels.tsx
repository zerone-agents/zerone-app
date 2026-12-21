'use client';

import { SessionTodoPanel } from '@/components/chat/SessionTodoPanel';
import { isWorkspaceMemoryPath } from '@/lib/workspace/path';
import type { WorkspaceTab } from '@/lib/workspace/types';

export function WorkspaceSharedPanels({ active }: { active?: WorkspaceTab }) {
  const visible = active?.kind === 'file' && !isWorkspaceMemoryPath(active.state.currentPath);

  return (
    <div
      data-workspace-shared-panels
      hidden={!visible}
      aria-hidden={!visible}
      inert={!visible}
      className="shrink-0 border-t border-border/40"
    >
      <SessionTodoPanel />
    </div>
  );
}
