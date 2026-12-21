'use client';

import { FileTree } from '@/components/project/FileTree';
import { usePanel } from '@/hooks/usePanel';
import type { RightWorkspaceController } from '@/hooks/useRightWorkspace';
import { resolveSessionDirectory } from '@/lib/session-directory';
import { createFileSelection } from '@/lib/workspace/file-selection';
import type { WorkspaceTab } from '@/lib/workspace/types';
import { WorkspacePreviewLayout } from './WorkspacePreviewLayout';

export function FileWorkspaceTab(props: {
  tab: Extract<WorkspaceTab, { kind: 'file' }>;
  controller: RightWorkspaceController;
  active: boolean;
  maxWidth: number;
  resizing?: boolean;
}) {
  const { tab, controller } = props;
  const { workingDirectory, workspaceDirectory, resolveBaseDir } = usePanel();
  const directory = resolveSessionDirectory(workingDirectory, workspaceDirectory);

  const handleFileSelect = (path: string) => {
    controller.selectFile(tab.id, createFileSelection(path));
  };

  const handleFileAdd = (path: string) => {
    window.dispatchEvent(new CustomEvent('attach-file-to-chat', {
      detail: { path, baseDir: resolveBaseDir(path) },
    }));
  };

  return (
    <WorkspacePreviewLayout
      {...props}
      selection={tab.state}
      baseDir={tab.state.currentPath ? resolveBaseDir(tab.state.currentPath) : undefined}
      onOpenFile={handleFileSelect}
    >
      <FileTree
        key={directory}
        instanceId={tab.id}
        workingDirectory={workingDirectory}
        workspaceDirectory={workspaceDirectory}
        onFileSelect={handleFileSelect}
        onFileAdd={handleFileAdd}
      />
    </WorkspacePreviewLayout>
  );
}
