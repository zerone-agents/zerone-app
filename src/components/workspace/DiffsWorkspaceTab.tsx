'use client';

import { SessionGitPanel } from '@/components/chat/SessionGitPanel';
import type { RightWorkspaceController } from '@/hooks/useRightWorkspace';
import { useTranslation } from '@/hooks/useTranslation';
import { relativeLocalPath } from '@/lib/open-local-path';
import { createFileSelection } from '@/lib/workspace/file-selection';
import type { WorkspaceTabFor } from '@/lib/workspace/types';
import type { GitStatusResponse } from '@/types';
import { WorkspacePreviewLayout } from './WorkspacePreviewLayout';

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
    <WorkspacePreviewLayout
      tab={tab}
      controller={controller}
      active={active}
      maxWidth={maxWidth}
      resizing={resizing}
      selection={selection ?? createFileSelection(null, 'diff')}
      baseDir={directory}
      onOpenFile={path => controller.createTab('file', { file: { currentPath: path } })}
    >
      {status ? (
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
      ) : (
        <p role="status" className="p-3 text-sm text-muted-foreground">{t('git.loading')}</p>
      )}
    </WorkspacePreviewLayout>
  );
}
