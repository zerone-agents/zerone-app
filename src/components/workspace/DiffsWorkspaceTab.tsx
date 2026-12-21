'use client';

import { SessionGitPanel } from '@/components/chat/SessionGitPanel';
import { PreviewPanel } from '@/components/layout/panels/PreviewPanel';
import type { RightWorkspaceController } from '@/hooks/useRightWorkspace';
import { useTranslation } from '@/hooks/useTranslation';
import { relativeLocalPath } from '@/lib/open-local-path';
import { createFileSelection } from '@/lib/workspace/file-selection';
import type { WorkspaceTabFor } from '@/lib/workspace/types';
import type { GitStatusResponse } from '@/types';

interface DiffsWorkspaceTabProps {
  tab: WorkspaceTabFor<'diffs'>;
  controller: RightWorkspaceController;
  directory: string;
  status: GitStatusResponse | null;
  active: boolean;
  maxWidth: number;
  resizing: boolean;
}

export function DiffsWorkspaceTab({
  tab, controller, directory, status, active, maxWidth, resizing,
}: DiffsWorkspaceTabProps) {
  const { t } = useTranslation();
  const { currentPath } = tab.state;
  const selection = currentPath && relativeLocalPath(currentPath, directory) !== currentPath ? tab.state : null;

  return (
    <section aria-label={t('workspace.diffs')} className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {status ? (
        <div className={`flex min-h-0 flex-col ${selection ? 'max-h-[40%]' : 'flex-1'}`}>
          <SessionGitPanel
            directory={directory}
            status={status}
            selection={selection}
            onOpenFile={(path, mode, revision = null) => {
              controller.selectFile(tab.id, selection?.currentPath === path && selection.revision === revision
                ? null
                : createFileSelection(path, mode, revision));
            }}
          />
        </div>
      ) : (
        <p role="status" className="p-3 text-sm text-muted-foreground">{t('git.loading')}</p>
      )}
      {selection?.currentPath && (
        <div className="min-h-0 flex-1 overflow-hidden border-t border-border/40">
          <PreviewPanel
            tabId={tab.id}
            sessionId={controller.sessionId}
            selection={selection}
            baseDir={directory}
            active={active}
            open
            maxWidth={maxWidth}
            width={maxWidth}
            resizable={false}
            externalResizing={resizing}
            onOpenExternal={() => {
              if (selection.currentPath) {
                void window.electronAPI?.preview?.open(selection.currentPath, directory, 'diff', controller.sessionId);
              }
            }}
            onOpenFile={path => controller.createTab('file', { file: { currentPath: path } })}
            onClose={() => controller.selectFile(tab.id, null)}
            registerDiscardGuard={controller.registerDiscardGuard}
          />
        </div>
      )}
    </section>
  );
}
