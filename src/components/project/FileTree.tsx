"use client";

import { useState, memo } from "react";
import { ArrowsClockwise, ArrowsInSimple, MagnifyingGlass } from "@/components/ui/icon";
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

export const FileTree = memo(function FileTree({ instanceId, workingDirectory, workspaceDirectory, onFileSelect, onFileAdd }: FileTreeProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const { t } = useTranslation();

  const activeDirectory = resolveSessionDirectory(workingDirectory, workspaceDirectory);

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
        <div className="flex items-center gap-0.5 shrink-0">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="h-7 w-7 text-muted-foreground hover:text-foreground"
                onClick={() => window.dispatchEvent(new CustomEvent('collapse-file-tree', { detail: { instanceId } }))}
                aria-label={t('fileTree.collapseAll')}
              >
                <ArrowsInSimple size={13} />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t('fileTree.collapseAll')}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="h-7 w-7 text-muted-foreground hover:text-foreground"
                onClick={() => window.dispatchEvent(new CustomEvent('refresh-file-tree', { detail: { instanceId } }))}
                aria-label={t('fileTree.refresh')}
              >
                <ArrowsClockwise size={13} />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t('fileTree.refresh')}</TooltipContent>
          </Tooltip>
        </div>
      </div>

      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        {activeDirectory ? (
          <div className="flex flex-col min-h-0 overflow-hidden flex-1">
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
