"use client";

import { useState, memo } from "react";
import { ArrowsClockwise, ArrowsInSimple, MagnifyingGlass, FolderOpen } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useTranslation } from "@/hooks/useTranslation";
import { resolveSessionDirectory } from "@/lib/session-directory";
import { DirectoryGroupContent } from "./DirectoryGroupContent";
export { mergeChildren, findNode, loadExpandedCascade } from "./file-tree-utils";

interface FileTreeProps {
  instanceId: string;
  workingDirectory: string;
  workspaceDirectory?: string;
  onFileSelect: (path: string) => void;
  onFileAdd?: (path: string) => void;
}

const dirLabel = (p: string) => p.replace(/\\/g, '/').split('/').pop() || p;

interface DirectoryGroupHeaderProps {
  instanceId: string;
  directory: string;
  label: string;
}

function DirectoryGroupHeader({ instanceId, directory, label }: DirectoryGroupHeaderProps) {
  const { t } = useTranslation();

  return (
    <div className="group/header flex items-center gap-2 px-2 py-1.5 bg-primary/5 hover:bg-primary/10 transition-colors shrink-0 h-auto">
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            className="flex items-center gap-2 min-w-0 cursor-pointer rounded"
            onClick={() => {
              if (window.electronAPI?.shell?.openPath) {
                window.electronAPI.shell.openPath(directory);
              } else {
                fetch('/api/files/open', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ path: directory }),
                }).catch(() => { });
              }
            }}
          >
            <FolderOpen size={14} className="text-primary/80 shrink-0" />
            <span className="text-[13px] font-medium truncate font-mono text-primary/80">
              {label}
            </span>
          </span>
        </TooltipTrigger>
        <TooltipContent side="left" className="max-w-sm">
          <p className="break-all text-xs">{directory}</p>
        </TooltipContent>
      </Tooltip>
      <div className="flex-1" />
      <div className="flex items-center gap-0.5 opacity-0 group-hover/header:opacity-100 transition-opacity shrink-0">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="h-5 w-5 text-muted-foreground hover:text-foreground hover:bg-transparent"
              onClick={(e) => { e.stopPropagation(); window.dispatchEvent(new CustomEvent('collapse-file-tree', { detail: { instanceId } })); }}
              aria-label={t('fileTree.collapseAll')}
            >
              <ArrowsInSimple size={12} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('fileTree.collapseAll')}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="h-5 w-5 text-muted-foreground hover:text-foreground hover:bg-transparent"
              onClick={(e) => { e.stopPropagation(); window.dispatchEvent(new CustomEvent('refresh-file-tree', { detail: { instanceId } })); }}
              aria-label={t('fileTree.refresh')}
            >
              <ArrowsClockwise size={12} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('fileTree.refresh')}</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}

export const FileTree = memo(function FileTree({ instanceId, workingDirectory, workspaceDirectory, onFileSelect, onFileAdd }: FileTreeProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const { t } = useTranslation();

  const activeDirectory = resolveSessionDirectory(workingDirectory, workspaceDirectory);
  const activeLabel = workingDirectory
    ? dirLabel(workingDirectory)
    : workspaceDirectory
      ? t('fileTree.workspace')
      : '';

  return (
    <div className="flex flex-col h-full min-h-0 overflow-hidden">
      <div className="flex items-center gap-1.5 px-2 py-1.5 shrink-0">
        <div className="relative flex-1 min-w-0">
          <MagnifyingGlass size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
          <Input
            placeholder={t('fileTree.filterFiles')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="h-7 pl-7 text-xs"
          />
        </div>
      </div>

      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        {activeDirectory ? (
          <div className="flex flex-col min-h-0 overflow-hidden flex-1">
            <DirectoryGroupHeader
              instanceId={instanceId}
              directory={activeDirectory}
              label={activeLabel}
            />
            <DirectoryGroupContent
              key={activeDirectory}
              instanceId={instanceId}
              directory={activeDirectory}
              searchQuery={searchQuery}
              onFileSelect={onFileSelect}
              onFileAdd={onFileAdd}
              isExpanded={true}
            />
          </div>
        ) : (
          <p className="py-4 text-center text-xs text-muted-foreground">
            {t('fileTree.selectFolder')}
          </p>
        )}
      </div>
    </div>
  );
});
