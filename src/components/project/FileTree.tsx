"use client";

import { useState, useCallback, useEffect, useRef } from "react";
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
  isExpanded: boolean;
  onToggle: () => void;
}

function DirectoryGroupHeader({ directory, label, isExpanded, onToggle }: DirectoryGroupHeaderProps) {
  const { t } = useTranslation();

  return (
    <div>
      <Button
        variant="ghost"
        onClick={onToggle}
        className="flex items-center gap-2 w-full px-2 py-1.5 mb-0.25 has-[>svg]:px-2 bg-muted/40 hover:bg-muted/60 rounded-none transition-colors text-left justify-start shrink-0 h-auto"
      >
        <span
          className="shrink-0 cursor-pointer hover:text-foreground transition-colors"
          onClick={(e) => {
            e.stopPropagation();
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
        <svg
          className={`w-3 h-3 text-muted-foreground transition-transform ${isExpanded ? 'rotate-90' : ''}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
      </Button>
    </div>
  );
}

interface ResizeHandleProps {
  containerRef: React.RefObject<HTMLDivElement | null>;
  onRatioChange: (ratio: number) => void;
}

function ResizeHandle({ containerRef, onRatioChange }: ResizeHandleProps) {
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    if (!isDragging) return;

    const handleMouseMove = (e: MouseEvent) => {
      e.preventDefault();
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const relativeY = e.clientY - rect.top;
      onRatioChange(Math.min(0.8, Math.max(0.2, relativeY / rect.height)));
    };

    const handleMouseUp = () => {
      setIsDragging(false);
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);

    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging, containerRef, onRatioChange]);

  return (
    <div
      className={`h-1 w-full cursor-row-resize transition-colors ${isDragging ? 'bg-primary/50' : 'hover:bg-primary/30'}`}
      onMouseDown={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      style={{ cursor: 'row-resize' }}
    />
  );
}

export function FileTree({ workingDirectory, workspaceDirectory, onFileSelect, onFileAdd }: FileTreeProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const hasWorkspace = !!workspaceDirectory;
  const hasWorkingDir = !!workingDirectory;
  const [workingDirExpanded, setWorkingDirExpanded] = useState(() => {
    if (typeof window === 'undefined') return true;
    try {
      const saved = localStorage.getItem('yione:working-dir-expanded');
      return saved !== null ? saved === 'true' : true;
    } catch { return true; }
  });
  const [workspaceExpanded, setWorkspaceExpanded] = useState(() => {
    if (typeof window === 'undefined') return true;
    try {
      const saved = localStorage.getItem('yione:workspace-expanded');
      if (saved !== null) return saved === 'true';
      return !hasWorkingDir;
    } catch { return !hasWorkingDir; }
  });
  const [splitRatio, setSplitRatio] = useState(() => {
    if (typeof window === 'undefined') return 0.5;
    try {
      const saved = localStorage.getItem('yione:file-tree-split-ratio');
      return saved !== null ? Math.min(0.8, Math.max(0.2, parseFloat(saved))) : 0.5;
    } catch { return 0.5; }
  });
  const containerRef = useRef<HTMLDivElement>(null);
  const { t } = useTranslation();

  const bothExpanded = hasWorkingDir && hasWorkspace && workingDirExpanded && workspaceExpanded;
  const bothCollapsed = !workingDirExpanded && !workspaceExpanded;

  const handleRatioChange = useCallback((ratio: number) => {
    setSplitRatio(ratio);
    try { localStorage.setItem('yione:file-tree-split-ratio', String(ratio)); } catch { /* ignore */ }
  }, []);

  const topFlex = splitRatio;
  const bottomFlex = 1 - splitRatio;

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

      <div ref={containerRef} className="flex-1 flex flex-col min-h-0 overflow-hidden">
        {!hasWorkingDir && !hasWorkspace ? (
          <p className="py-4 text-center text-xs text-muted-foreground">
            {t('fileTree.selectFolder')}
          </p>
        ) : (
          <>
            {hasWorkingDir && (
              <div
                className={`flex flex-col min-h-0 overflow-hidden ${bothCollapsed ? 'shrink-0' : ''
                  }`}
                style={{
                  flex: bothExpanded ? topFlex : workingDirExpanded ? 1 : undefined
                }}
              >
                <DirectoryGroupHeader
                  directory={workingDirectory}
                  label={dirLabel(workingDirectory)}
                  isExpanded={workingDirExpanded}
                  onToggle={() => {
                    const next = !workingDirExpanded;
                    setWorkingDirExpanded(next);
                    localStorage.setItem('yione:working-dir-expanded', String(next));
                  }}
                />
                {workingDirExpanded && (
                  <DirectoryGroupContent
                    directory={workingDirectory}
                    searchQuery={searchQuery}
                    onFileSelect={onFileSelect}
                    onFileAdd={onFileAdd}
                    isExpanded={true}
                  />
                )}
              </div>
            )}

            {hasWorkingDir && hasWorkspace && workingDirExpanded && workspaceExpanded && (
              <ResizeHandle containerRef={containerRef} onRatioChange={handleRatioChange} />
            )}

            {hasWorkspace && (
              <div
                className={`flex flex-col min-h-0 overflow-hidden ${!workspaceExpanded ? 'shrink-0' : ''
                  }`}
                style={{
                  flex: bothExpanded ? bottomFlex : workspaceExpanded ? 1 : undefined
                }}
              >
                <DirectoryGroupHeader
                  directory={workspaceDirectory}
                  label={t('fileTree.defaultWorkspace')}
                  isExpanded={workspaceExpanded}
                  onToggle={() => {
                    const next = !workspaceExpanded;
                    setWorkspaceExpanded(next);
                    localStorage.setItem('yione:workspace-expanded', String(next));
                  }}
                />
                {workspaceExpanded && (
                  <DirectoryGroupContent
                    directory={workspaceDirectory}
                    searchQuery={searchQuery}
                    onFileSelect={onFileSelect}
                    onFileAdd={onFileAdd}
                    isExpanded={true}
                  />
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
