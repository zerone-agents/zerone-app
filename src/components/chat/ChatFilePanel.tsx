'use client';

import { useState, useCallback } from 'react';
import { usePanel } from '@/hooks/usePanel';
import { ResizeHandle } from '@/components/layout/ResizeHandle';
import { FileTree } from '@/components/project/FileTree';

const PANEL_MIN_WIDTH = 220;
const PANEL_MAX_WIDTH = 500;
const PANEL_DEFAULT_WIDTH = 280;

export function ChatFilePanel({ open }: { open: boolean }) {
  const { workingDirectory, workspaceDirectory, previewFile, setPreviewFile, setPreviewOpen } = usePanel();
  const [width, setWidth] = useState(PANEL_DEFAULT_WIDTH);

  const handleResize = useCallback((delta: number) => {
    setWidth((w) => Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, w - delta)));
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
      className="flex h-full overflow-hidden transition-[width,min-width] duration-200"
      style={{ width: open ? width : 0, minWidth: open ? width : 0 }}
    >
      <div className="flex h-full flex-1 flex-col overflow-hidden border-l border-border/40 bg-background">
        {open && <ResizeHandle side="left" onResize={handleResize} />}
        <div className="flex-1 min-h-0 overflow-hidden">
          <FileTree
            workingDirectory={workingDirectory}
            workspaceDirectory={workspaceDirectory}
            onFileSelect={handleFileSelect}
            onFileAdd={handleFileAdd}
          />
        </div>
      </div>
    </div>
  );
}
