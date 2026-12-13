'use client';

import { SessionGitPanel } from '@/components/chat/SessionGitPanel';
import { SessionTodoPanel } from '@/components/chat/SessionTodoPanel';
import type { RightWorkspaceController } from '@/hooks/useRightWorkspace';

export function WorkspaceSharedPanels({ controller }: { controller: RightWorkspaceController }) {
  const active = controller.state.tabs.find(tab => tab.id === controller.state.activeTabId);
  if (!active || active.kind !== 'file') return null;

  return (
    <div data-workspace-shared-panels className="shrink-0 border-t border-border/40">
      <SessionGitPanel
        currentPath={active.state.currentPath}
        mode={active.state.mode}
        revision={active.state.revision}
        onOpenFile={(path, mode, revision = null) => {
          const sameDiff = active.state.currentPath === path
            && active.state.mode === mode
            && active.state.revision === revision;
          return sameDiff
            ? controller.selectFile(active.id, null)
            : controller.selectFile(active.id, path, mode, revision);
        }}
      />
      <SessionTodoPanel />
    </div>
  );
}
