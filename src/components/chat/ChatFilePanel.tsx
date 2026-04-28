'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { usePanel } from '@/hooks/usePanel';
import { ResizeHandle } from '@/components/layout/ResizeHandle';
import { FileTree } from '@/components/project/FileTree';

const PANEL_MIN_WIDTH = 220;
const PANEL_MAX_WIDTH = 500;
const PANEL_DEFAULT_WIDTH = 280;

export function ChatFilePanel({ open, onWidthChange }: { open: boolean; onWidthChange?: (width: number) => void }) {
  const { workingDirectory, workspaceDirectory, previewFile, setPreviewFile, setPreviewOpen } = usePanel();
  const [width, setWidth] = useState(PANEL_DEFAULT_WIDTH);
  const [resizing, setResizing] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!onWidthChange) return;
    onWidthChange(open ? width : 0);
  }, [width, open, onWidthChange]);

  useEffect(() => {
    if (!onWidthChange || !panelRef.current) return;
    const el = panelRef.current;
    const observer = new ResizeObserver(() => {
      onWidthChange(el.offsetWidth);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [onWidthChange]);

  const handleResize = useCallback((delta: number) => {
    setWidth((w) => Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, w - delta)));
  }, []);

  const handleResizeStart = useCallback(() => {
    setResizing(true);
  }, []);

  const handleResizeEnd = useCallback(() => {
    setResizing(false);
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
      ref={panelRef}
      className={`flex h-full shrink-0 overflow-hidden ${resizing ? '' : 'transition-[width,min-width] duration-200'}`}
      style={{ width: open ? width : 0, minWidth: open ? width : 0 }}
    >
      <div className="flex h-full flex-1 flex-col overflow-hidden border-l border-border/40 bg-background">
        {open && <ResizeHandle side="left" onResize={handleResize} onResizeStart={handleResizeStart} onResizeEnd={handleResizeEnd} />}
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
