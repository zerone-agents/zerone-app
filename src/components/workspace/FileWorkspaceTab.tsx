'use client';

import { useState } from 'react';
import { Copy, FolderOpen, SidebarSimple } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { FileTree } from '@/components/project/FileTree';
import { PreviewPanel } from '@/components/layout/panels/PreviewPanel';
import { ResizeHandle } from '@/components/layout/ResizeHandle';
import { WorkspaceSharedPanels } from './WorkspaceSharedPanels';
import { usePanel } from '@/hooks/usePanel';
import type { RightWorkspaceController } from '@/hooks/useRightWorkspace';
import { useTranslation } from '@/hooks/useTranslation';
import { resolveSessionDirectory } from '@/lib/session-directory';
import { isWorkspaceMemoryPath } from '@/lib/workspace/path';
import type { WorkspaceTab } from '@/lib/workspace/types';

export function FileWorkspaceTab(props: {
  tab: Extract<WorkspaceTab, { kind: 'file' }>;
  controller: RightWorkspaceController;
  active: boolean;
  maxWidth: number;
  resizing?: boolean;
}) {
  const { tab, controller, active, maxWidth, resizing = false } = props;
  const [treeResizing, setTreeResizing] = useState(false);
  const {
    workingDirectory,
    workspaceDirectory,
    sessionId,
    resolveBaseDir,
  } = usePanel();
  const { t } = useTranslation();
  const treeVisible = tab.state.treeVisible;
  const isMemory = isWorkspaceMemoryPath(tab.state.currentPath);
  const treeEnabled = !isMemory;
  const treeOpen = treeEnabled && treeVisible;
  const spanHeader = Boolean(tab.state.currentPath) && !isMemory;
  const previewWidth = Math.max(0, maxWidth - (treeOpen ? controller.state.fileTreeWidth : 0));
  const directory = resolveSessionDirectory(workingDirectory, workspaceDirectory);
  const directoryLabel = workingDirectory
    ? directory.replace(/\\/g, '/').split('/').filter(Boolean).pop() || ''
    : t('fileTree.workspace');
  const handleOpenDirectory = () => {
    if (!directory) return;
    if (window.electronAPI?.shell?.openPath) {
      window.electronAPI.shell.openPath(directory);
    } else {
      fetch('/api/files/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: directory }),
      }).catch(() => {});
    }
  };

  const handleFileSelect = (path: string) => {
    controller.selectFile(tab.id, path);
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

  const treeToggle = (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={t(treeVisible ? 'workspace.hideFileTree' : 'workspace.showFileTree')}
      aria-expanded={treeVisible}
      onClick={() => controller.setTreeVisible(tab.id, !treeVisible)}
      className="h-7 w-7"
    >
      <SidebarSimple size={15} />
    </Button>
  );

  return (
    <section
      aria-label={t('workspace.files')}
      data-workspace-file-tab={tab.id}
      className="flex h-full min-h-0 flex-1 flex-col"
    >
      {!tab.state.currentPath ? (
        <div
          data-file-empty-header
          className="flex h-11 shrink-0 items-center gap-1 border-b border-border/40 pl-3 pr-2"
        >
          {directory ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleOpenDirectory}
              title={directory}
              className="h-auto min-w-0 max-w-64 justify-start gap-1.5 px-1 py-0.5 text-[13px] font-medium text-primary/80 hover:bg-primary/5"
            >
              <FolderOpen size={14} className="shrink-0" />
              <span className="truncate font-mono">{directoryLabel}</span>
            </Button>
          ) : null}
          <div className="flex-1" />
          {treeToggle}
        </div>
      ) : null}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div
          data-workspace-preview={tab.id}
          className={`flex min-w-0 flex-1 overflow-hidden ${spanHeader ? 'static overflow-visible' : 'relative'}`}
        >
          <PreviewPanel
            tabId={tab.id}
            sessionId={sessionId}
            filePath={tab.state.currentPath}
            mode={tab.state.mode}
            revision={tab.state.revision}
            baseDir={tab.state.currentPath ? resolveBaseDir(tab.state.currentPath) : undefined}
            active={active}
            open={Boolean(tab.state.currentPath)}
            maxWidth={previewWidth}
            width={previewWidth}
            onWidthChange={controller.setPreviewWidth}
            resizable={false}
            externalResizing={resizing || treeResizing}
            headerSpansWorkspace={spanHeader}
            directoryLabel={directory ? directoryLabel : undefined}
            directoryPath={directory || undefined}
            onOpenDirectory={directory ? handleOpenDirectory : undefined}
            onOpenExternal={handleOpenExternal}
            onOpenFile={path => { controller.selectFile(tab.id, path); }}
            onClose={() => { controller.selectFile(tab.id, null); }}
            registerDiscardGuard={controller.registerDiscardGuard}
            headerAction={treeToggle}
          />
          {!tab.state.currentPath ? (
            <div
              data-file-empty-state
              className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center"
            >
              <Copy size={42} strokeWidth={1.5} className="text-muted-foreground/70" aria-hidden="true" />
              <p className="mt-4 text-base font-medium text-foreground">{t('workspace.openFile')}</p>
              <p className="mt-1.5 text-sm text-muted-foreground">{t('workspace.selectFileHint')}</p>
            </div>
          ) : null}
        </div>

        {treeEnabled ? (
          <div
            data-file-tree-column={tab.id}
            aria-hidden={!treeVisible}
            inert={!treeVisible}
            className={`flex h-full min-h-0 shrink-0 flex-col overflow-hidden bg-background ${treeVisible ? 'border-l border-border/40' : ''} ${spanHeader ? 'pt-11' : ''} ${!resizing && !treeResizing ? 'transition-[width,opacity] duration-200 ease-out motion-reduce:transition-none' : ''}`}
            style={{
              width: treeVisible ? Math.min(controller.state.fileTreeWidth, Math.max(0, maxWidth)) : 0,
              opacity: treeVisible ? 1 : 0,
            }}
          >
            <div
              data-file-tree={tab.id}
              data-tree-overlay={false}
              className="relative flex min-h-0 flex-1 overflow-hidden"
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
              <ResizeHandle
                side="left"
                onResize={delta => controller.setFileTreeWidth(controller.state.fileTreeWidth - delta)}
                onResizeStart={() => setTreeResizing(true)}
                onResizeEnd={() => setTreeResizing(false)}
              />
            </div>
            {active ? <WorkspaceSharedPanels controller={controller} /> : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
