'use client';

import { SidebarSimple } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { FileTree } from '@/components/project/FileTree';
import { PreviewPanel } from '@/components/layout/panels/PreviewPanel';
import { ResizeHandle } from '@/components/layout/ResizeHandle';
import { usePanel } from '@/hooks/usePanel';
import type { RightWorkspaceController } from '@/hooks/useRightWorkspace';
import { useTranslation } from '@/hooks/useTranslation';
import { resolveSessionDirectory } from '@/lib/session-directory';
import type { WorkspaceTab } from '@/lib/workspace/types';
import { cn } from '@/lib/utils';

export function FileWorkspaceTab(props: {
  tab: Extract<WorkspaceTab, { kind: 'file' }>;
  controller: RightWorkspaceController;
  active: boolean;
  maxWidth: number;
}) {
  const { tab, controller, active, maxWidth } = props;
  const {
    workingDirectory,
    workspaceDirectory,
    sessionId,
    resolveBaseDir,
  } = usePanel();
  const { t } = useTranslation();
  const narrow = maxWidth < 560 || maxWidth - controller.state.fileTreeWidth < 280;
  const treeVisible = tab.state.treeVisible;
  const directory = resolveSessionDirectory(workingDirectory, workspaceDirectory);

  const handleFileSelect = (path: string) => {
    const selected = controller.selectFile(tab.id, path);
    if (selected && narrow) controller.setTreeVisible(tab.id, false);
  };

  const handleFileAdd = (path: string) => {
    window.dispatchEvent(new CustomEvent('attach-file-to-chat', {
      detail: { path, baseDir: resolveBaseDir(path) },
    }));
  };

  const handleOpenExternal = () => {
    const filePath = tab.state.currentPath;
    if (!filePath || !window.electronAPI?.preview?.open) return;
    window.electronAPI.preview.open(
      filePath,
      resolveBaseDir(filePath),
      tab.state.mode,
      sessionId || undefined,
    );
  };

  return (
    <section
      aria-label={t('workspace.files')}
      data-workspace-file-tab={tab.id}
      className="flex h-full min-h-0 flex-1 flex-col"
    >
      <div className="flex h-9 shrink-0 items-center border-b border-border/40 px-1.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t(treeVisible ? 'workspace.hideFileTree' : 'workspace.showFileTree')}
          aria-expanded={treeVisible}
          onClick={() => controller.setTreeVisible(tab.id, !treeVisible)}
        >
          <SidebarSimple size={15} />
        </Button>
      </div>

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {treeVisible ? (
          <div
            data-file-tree={tab.id}
            data-tree-overlay={narrow}
            className={cn(
              'flex h-full min-h-0 shrink-0 bg-background',
              narrow ? 'absolute inset-y-0 left-0 z-20 border-r border-border/40 shadow-lg' : 'relative border-r border-border/40',
            )}
            style={{ width: Math.min(controller.state.fileTreeWidth, Math.max(0, maxWidth)) }}
          >
            <div className="min-w-0 flex-1 overflow-hidden">
              <FileTree
                key={directory}
                instanceId={tab.id}
                workingDirectory={workingDirectory}
                workspaceDirectory={workspaceDirectory}
                onFileSelect={handleFileSelect}
                onFileAdd={handleFileAdd}
              />
            </div>
            {!narrow ? (
              <ResizeHandle
                side="right"
                onResize={delta => controller.setFileTreeWidth(controller.state.fileTreeWidth + delta)}
              />
            ) : null}
          </div>
        ) : null}

        <div className="flex min-w-0 flex-1 overflow-hidden">
          <PreviewPanel
            tabId={tab.id}
            sessionId={sessionId}
            filePath={tab.state.currentPath}
            mode={tab.state.mode}
            revision={tab.state.revision}
            baseDir={tab.state.currentPath ? resolveBaseDir(tab.state.currentPath) : undefined}
            active={active}
            open={Boolean(tab.state.currentPath)}
            maxWidth={Math.max(0, maxWidth - (!narrow && treeVisible ? controller.state.fileTreeWidth : 0))}
            width={controller.state.previewWidth}
            onWidthChange={controller.setPreviewWidth}
            onOpenExternal={handleOpenExternal}
            onOpenFile={path => { controller.selectFile(tab.id, path); }}
            onClose={() => { controller.selectFile(tab.id, null); }}
            registerDiscardGuard={controller.registerDiscardGuard}
          />
        </div>
      </div>
    </section>
  );
}
