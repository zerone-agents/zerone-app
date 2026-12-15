'use client';

import { SessionGitPanel } from '@/components/chat/SessionGitPanel';
import { SessionTodoPanel } from '@/components/chat/SessionTodoPanel';
import type { RightWorkspaceController } from '@/hooks/useRightWorkspace';
import { isWorkspaceMemoryPath } from '@/lib/workspace/path';

export function WorkspaceSharedPanels({ controller }: { controller: RightWorkspaceController }) {
  const active = controller.state.tabs.find(tab => tab.id === controller.state.activeTabId);
  const activeFile = active?.kind === 'file' && !isWorkspaceMemoryPath(active.state.currentPath)
    ? active
    : null;
  const visible = activeFile !== null;

  return (
    <div
      data-workspace-shared-panels
      hidden={!visible}
      aria-hidden={!visible}
      inert={!visible}
      className="shrink-0 border-t border-border/40"
    >
      <SessionGitPanel
        currentPath={activeFile?.state.currentPath ?? null}
        mode={activeFile?.state.mode ?? 'file'}
        revision={activeFile?.state.revision ?? null}
        onOpenFile={(path, mode, revision = null) => {
          if (!activeFile) return false;
          const sameDiff = activeFile.state.currentPath === path
            && activeFile.state.mode === mode
            && activeFile.state.revision === revision;
          return sameDiff
            ? controller.selectFile(activeFile.id, null)
            : controller.selectFile(activeFile.id, path, mode, revision);
        }}
      />
      <SessionTodoPanel />
    </div>
  );
}
