"use client";

import { useState } from "react";
import { ArrowsClockwise, MagnifyingGlass, FolderOpen } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/hooks/useTranslation";
import { DirectoryGroupContent } from "./DirectoryGroupContent";
export { mergeChildren, findNode, loadExpandedCascade } from "./file-tree-utils";

interface FileTreeProps {
  workingDirectory: string;
  workspaceDirectory?: string;
  onFileSelect: (path: string) => void;
  onFileAdd?: (path: string) => void;
}

const dirLabel = (p: string) => p.replace(/\\/g, '/').split('/').pop() || p;

interface DirectoryGroupHeaderProps {
  directory: string;
  label: string;
}

function DirectoryGroupHeader({ directory, label }: DirectoryGroupHeaderProps) {
  const { t } = useTranslation();

  return (
    <div className="flex items-center gap-2 px-2 py-1.5 bg-muted/40 shrink-0 h-auto">
      <span
        className="shrink-0 cursor-pointer hover:text-foreground transition-colors"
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
        title={t('fileTree.openFolder')}
      >
        <FolderOpen size={14} className="text-muted-foreground" />
      </span>
      <span className="text-[13px] font-medium truncate flex-1">
        {label}
      </span>
    </div>
  );
}

export function FileTree({ workingDirectory, workspaceDirectory, onFileSelect, onFileAdd }: FileTreeProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const { t } = useTranslation();

  const activeDirectory = workingDirectory || workspaceDirectory || '';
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
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => window.dispatchEvent(new Event('refresh-file-tree'))}
          className="h-7 w-7 shrink-0"
        >
          <ArrowsClockwise size={12} />
          <span className="sr-only">{t('fileTree.refresh')}</span>
        </Button>
      </div>

      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        {activeDirectory ? (
          <div className="flex flex-col min-h-0 overflow-hidden flex-1">
            <DirectoryGroupHeader
              directory={activeDirectory}
              label={activeLabel}
            />
            <DirectoryGroupContent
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
}
