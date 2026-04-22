"use client";

import { useState, useCallback, useEffect } from "react";
import { X, FolderOpen } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { usePanel } from "@/hooks/usePanel";
import { useTranslation } from "@/hooks/useTranslation";
import { ResizeHandle } from "@/components/layout/ResizeHandle";
import { FileTree } from "@/components/project/FileTree";
import { TaskList } from "@/components/project/TaskList";

const TREE_MIN_WIDTH = 220;
const TREE_MAX_WIDTH = 500;
const TREE_DEFAULT_WIDTH = 280;

export function FileTreePanel({ open }: { open: boolean }) {
  const { workingDirectory, extraDirectories, sessionId, previewFile, setPreviewFile, setPreviewOpen, setFileTreeOpen } = usePanel();
  const { t } = useTranslation();
  const [width, setWidth] = useState(TREE_DEFAULT_WIDTH);

  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (open) {
      const timer = requestAnimationFrame(() => setExpanded(true));
      return () => cancelAnimationFrame(timer);
    } else {
      const timer = setTimeout(() => setExpanded(false), 0);
      return () => clearTimeout(timer);
    }
  }, [open]);

  const [contentOpacity, setContentOpacity] = useState(open ? 1 : 0);
  useEffect(() => {
    const timer = setTimeout(() => setContentOpacity(open ? 1 : 0), 0);
    return () => clearTimeout(timer);
  }, [open]);

  const handleResize = useCallback((delta: number) => {
    setWidth((w) => Math.min(TREE_MAX_WIDTH, Math.max(TREE_MIN_WIDTH, w - delta)));
  }, []);

  const handleFileAdd = useCallback((path: string) => {
    window.dispatchEvent(new CustomEvent('attach-file-to-chat', { detail: { path } }));
  }, []);

  const handleFileSelect = useCallback((path: string) => {
    if (previewFile === path) {
      setPreviewFile(null);
      setPreviewOpen(false);
    } else {
      setPreviewFile(path);
      setPreviewOpen(true);
    }
  }, [previewFile, setPreviewFile, setPreviewOpen]);

  return (
    <div
      className="flex h-full shrink-0 overflow-hidden transition-[width] duration-200"
      style={{ width: expanded ? width : 0 }}
    >
      <div className="flex h-full flex-1 flex-col overflow-hidden border-r border-border/40 bg-background transition-opacity duration-200" style={{ opacity: contentOpacity }}>
          {open && <ResizeHandle side="left" onResize={handleResize} />}

          {/* Project root directory */}
          {workingDirectory && (
            <div className="shrink-0 px-3 py-2 border-b border-border/40">
              <div className="flex items-center gap-1.5">
                <FolderOpen size={12} className="shrink-0 text-muted-foreground" />
                <span className="text-[11px] text-muted-foreground truncate" title={workingDirectory}>
                  {workingDirectory.split(/[\\/]/).filter(Boolean).pop() || workingDirectory}
                </span>
              </div>
            </div>
          )}

          <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
            <div className="shrink-0 px-3 pb-3">
              <TaskList sessionId={sessionId} />
            </div>

            <div className="mx-3 mt-1 mb-2 border-t border-border/40" />

            <div className="flex-1 min-h-0 overflow-hidden">
              <FileTree
                workingDirectory={workingDirectory}
                extraDirectories={extraDirectories}
                onFileSelect={handleFileSelect}
                onFileAdd={handleFileAdd}
              />
            </div>
          </div>
        </div>
    </div>
  );
}
