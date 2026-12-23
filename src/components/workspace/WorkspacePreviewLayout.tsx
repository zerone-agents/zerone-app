'use client';

import { useRef, useState, type ReactNode } from 'react';
import { Copy, FolderOpen, GitBranch, TreeView } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { PreviewPanel } from '@/components/layout/panels/PreviewPanel';
import { ResizeHandle } from '@/components/layout/ResizeHandle';
import { usePanel } from '@/hooks/usePanel';
import type { RightWorkspaceController } from '@/hooks/useRightWorkspace';
import { useTranslation } from '@/hooks/useTranslation';
import { openLocalPath } from '@/lib/open-local-path';
import { resolveSessionDirectory } from '@/lib/session-directory';
import { isWorkspaceMemoryPath } from '@/lib/workspace/path';
import { WORKSPACE_LIMITS, type FileSelection, type WorkspaceTab } from '@/lib/workspace/types';

interface WorkspacePreviewLayoutProps {
  tab: Extract<WorkspaceTab, { kind: 'file' | 'diffs' }>;
  controller: RightWorkspaceController;
  active: boolean;
  maxWidth: number;
  resizing?: boolean;
  selection: FileSelection;
  baseDir?: string;
  onOpenFile: (path: string) => void;
  children: ReactNode;
}

export function WorkspacePreviewLayout({
  tab, controller, active, maxWidth, resizing = false, selection, baseDir, onOpenFile, children,
}: WorkspacePreviewLayoutProps) {
  const [treeResizing, setTreeResizing] = useState(false);
  const treeColumn = useRef<HTMLDivElement>(null);
  const treeDrag = useRef<{ sessionId: string; initialWidth: number; rawWidth: number } | null>(null);
  const { workingDirectory, workspaceDirectory, sessionId } = usePanel();
  const { t } = useTranslation();
  const isDiffs = tab.kind === 'diffs';
  const EmptyIcon = isDiffs ? GitBranch : Copy;
  const treeVisible = tab.state.treeVisible ?? true;
  const isMemory = !isDiffs && isWorkspaceMemoryPath(selection.currentPath);
  const treeEnabled = !isMemory;
  const spanHeader = Boolean(selection.currentPath) && !isMemory;
  // Reserve preview space without overwriting the saved width on a narrow screen.
  const treeLimit = Math.floor(maxWidth * WORKSPACE_LIMITS.maxFileTreeWidthRatio);
  const clampTreeWidth = (width: number) =>
    Math.min(treeLimit, Math.max(WORKSPACE_LIMITS.minFileTreeWidth, width));
  // Include the aside's 1px border so the cap matches treeLimit even during a drag.
  const treeCap = `max(${WORKSPACE_LIMITS.minFileTreeWidth}px, round(down, (100% + 1px) * ${WORKSPACE_LIMITS.maxFileTreeWidthRatio}, 1px))`;
  const preferredWidth = treeVisible ? controller.state.fileTreeWidth : 0;
  // Let flexbox size the preview on pointer moves. Only commit the workspace
  // snapshot on release, and keep the raw width so reversing at a limit tracks the pointer.
  const startTreeResize = () => {
    const treeWidth = treeColumn.current?.getBoundingClientRect().width ?? clampTreeWidth(preferredWidth);
    treeDrag.current = { sessionId: controller.sessionId, initialWidth: treeWidth, rawWidth: treeWidth };
    setTreeResizing(true);
  };
  const resizeTree = (delta: number) => {
    const drag = treeDrag.current;
    if (!drag || !treeColumn.current) return;
    drag.rawWidth -= delta;
    treeColumn.current.style.width = `${clampTreeWidth(drag.rawWidth)}px`;
  };
  const endTreeResize = () => {
    const drag = treeDrag.current;
    treeDrag.current = null;
    setTreeResizing(false);
    if (!drag || drag.sessionId !== controller.sessionId || treeLimit <= WORKSPACE_LIMITS.minFileTreeWidth) {
      if (treeColumn.current) treeColumn.current.style.width = `${preferredWidth}px`;
      return;
    }
    const width = clampTreeWidth(drag.rawWidth);
    if (width !== drag.initialWidth) controller.setFileTreeWidth(width);
    else if (treeColumn.current) treeColumn.current.style.width = `${preferredWidth}px`;
  };
  const directory = resolveSessionDirectory(workingDirectory, workspaceDirectory);
  const directoryLabel = workingDirectory
    ? directory.replace(/\\/g, '/').split('/').filter(Boolean).pop() || ''
    : t('fileTree.workspace');
  const handleOpenDirectory = () => openLocalPath(directory);

  const handleOpenExternal = () => {
    const filePath = selection.currentPath;
    if (!filePath || !window.electronAPI?.preview?.open) return;
    window.electronAPI.preview.open(filePath, baseDir, selection.mode, sessionId || undefined);
  };

  const treeToggleLabel = isDiffs
    ? t(treeVisible ? 'workspace.hideGitTree' : 'workspace.showGitTree')
    : t(treeVisible ? 'workspace.hideFileTree' : 'workspace.showFileTree');
  const treeToggle = (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={treeToggleLabel}
      aria-expanded={treeVisible}
      onClick={() => controller.setTreeVisible(tab.id, !treeVisible)}
      className="h-7 w-7 aria-expanded:bg-primary/10 aria-expanded:text-primary aria-expanded:hover:bg-primary/15 aria-expanded:hover:text-primary"
    >
      <TreeView size={15} weight={treeVisible ? 'duotone' : 'regular'} aria-hidden="true" />
    </Button>
  );

  return (
    <section
      aria-label={t(isDiffs ? 'workspace.diffs' : 'workspace.files')}
      data-workspace-file-tab={isDiffs ? undefined : tab.id}
      data-workspace-diffs-tab={isDiffs ? tab.id : undefined}
      className="flex h-full min-h-0 flex-1 flex-col"
    >
      {!selection.currentPath ? (
        <div
          data-file-empty-header={isDiffs ? undefined : true}
          className="flex h-11 shrink-0 items-center gap-1 border-b border-border/40 pl-3 pr-2"
        >
          {directory ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleOpenDirectory}
              title={directory}
              className="h-auto min-w-0 max-w-64 justify-start gap-1.5 px-2 py-1.5 has-[>svg]:px-2 text-[13px] font-medium text-primary/80 hover:bg-primary/5"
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
            selection={selection}
            baseDir={baseDir}
            active={active}
            open={Boolean(selection.currentPath)}
            externalResizing={resizing || treeResizing}
            headerSpansWorkspace={spanHeader}
            directoryLabel={!isDiffs && directory ? directoryLabel : undefined}
            directoryPath={directory || undefined}
            onOpenDirectory={directory ? handleOpenDirectory : undefined}
            onOpenExternal={handleOpenExternal}
            onOpenFile={onOpenFile}
            onClose={() => { controller.selectFile(tab.id, null); }}
            registerDiscardGuard={controller.registerDiscardGuard}
            headerAction={treeToggle}
          />
          {!selection.currentPath ? (
            <div
              data-file-empty-state={isDiffs ? undefined : true}
              data-diffs-empty-state={isDiffs ? true : undefined}
              className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center"
            >
              <EmptyIcon size={42} strokeWidth={1.5} className="text-muted-foreground/70" aria-hidden="true" />
              <p className="mt-4 text-base font-medium text-foreground">{t(isDiffs ? 'workspace.previewDiff' : 'workspace.openFile')}</p>
              <p className="mt-1.5 text-sm text-muted-foreground">{t(isDiffs ? 'workspace.selectDiffHint' : 'workspace.selectFileHint')}</p>
            </div>
          ) : null}
        </div>

        {treeEnabled ? (
          <div
            ref={treeColumn}
            data-file-tree-column={isDiffs ? undefined : tab.id}
            data-git-tree-column={isDiffs ? tab.id : undefined}
            aria-hidden={!treeVisible}
            inert={!treeVisible}
            className={`flex h-full min-h-0 shrink-0 flex-col overflow-hidden bg-background ${treeVisible ? 'border-l border-border/40' : ''} ${spanHeader ? 'pt-11' : ''} ${!resizing && !treeResizing ? 'transition-[width,opacity] duration-200 ease-out motion-reduce:transition-none' : ''}`}
            style={{
              width: preferredWidth,
              maxWidth: treeCap,
              opacity: treeVisible ? 1 : 0,
            }}
          >
            <div
              data-file-tree={isDiffs ? undefined : tab.id}
              data-git-tree={isDiffs ? tab.id : undefined}
              data-tree-overlay={false}
              className="relative flex min-h-0 flex-1 overflow-hidden"
            >
              {(treeResizing || treeLimit > WORKSPACE_LIMITS.minFileTreeWidth) && (
                <ResizeHandle
                  side="left"
                  onResize={resizeTree}
                  onResizeStart={startTreeResize}
                  onResizeEnd={endTreeResize}
                />
              )}
              <div className="min-w-0 flex-1 overflow-hidden">
                {children}
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
