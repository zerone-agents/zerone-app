'use client';

import { useState, useCallback } from 'react';
import { usePanel } from '@/hooks/usePanel';
import { FileTree } from '@/components/project/FileTree';
import { SessionTodoPanel } from '@/components/chat/SessionTodoPanel';
import { SessionGitPanel } from '@/components/chat/SessionGitPanel';
import { ResizeHandle } from '@/components/layout/ResizeHandle';
import { showToast } from '@/hooks/useToast';
import { useTranslation } from '@/hooks/useTranslation';
import { resolveSessionDirectory } from '@/lib/session-directory';

const MIN_PANEL_WIDTH = 240;
const CONVERSATION_MIN = 320;
const PREVIEW_MIN = 280;
const STORAGE_KEY = 'zerone:file-tree-width';


export function ChatFilePanel({ open }: { open: boolean }) {
  const { workingDirectory, workspaceDirectory, resolveBaseDir, previewFile, setPreviewFile, maxPreviewWidth } = usePanel();
  const { t } = useTranslation();

  const [panelWidth, setPanelWidth] = useState(() => {
    if (typeof window === 'undefined') return MIN_PANEL_WIDTH;
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) return Math.max(MIN_PANEL_WIDTH, parseInt(saved, 10));
    } catch { /* ignore */ }
    return MIN_PANEL_WIDTH;
  });
  const [resizing, setResizing] = useState(false);

  const handleResize = useCallback((delta: number) => {
    setPanelWidth((w) => {
      const max = Math.max(MIN_PANEL_WIDTH, window.innerWidth - 240 - PREVIEW_MIN - CONVERSATION_MIN - 12);
      const next = Math.max(MIN_PANEL_WIDTH, Math.min(max, w - delta));
      try { localStorage.setItem(STORAGE_KEY, String(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const handleResizeStart = useCallback(() => {
    setResizing(true);
  }, []);

  const handleResizeEnd = useCallback(() => {
    setResizing(false);
    window.dispatchEvent(new Event("file-tree-resized"));
  }, []);

  const handleFileAdd = useCallback((path: string) => {
    window.dispatchEvent(new CustomEvent('attach-file-to-chat', { detail: { path, baseDir: resolveBaseDir(path) } }));
  }, [resolveBaseDir]);

  const handleFileSelect = useCallback((path: string) => {
    if (maxPreviewWidth < PREVIEW_MIN) {
      showToast({ type: 'warning', message: t('preview.insufficientSpace') });
      return;
    }
    if (previewFile === path) {
      setPreviewFile(null);
    } else {
      setPreviewFile(path);
    }
  }, [previewFile, setPreviewFile, maxPreviewWidth, t]);

  const effectiveWidth = open ? panelWidth : 0;

  return (
    <div
      className={`flex h-full shrink-0 overflow-hidden ${resizing ? '' : 'transition-[width,min-width] duration-200'}`}
      style={{ width: effectiveWidth, minWidth: effectiveWidth, maxWidth: effectiveWidth }}
    >
      {open && (
        <>
          <ResizeHandle side="left" onResize={handleResize} onResizeStart={handleResizeStart} onResizeEnd={handleResizeEnd} />
          <div className="flex h-full flex-1 flex-col bg-background overflow-hidden border-l border-border/40">
            <div className="flex-1 min-h-0 overflow-hidden">
              <FileTree
                key={resolveSessionDirectory(workingDirectory, workspaceDirectory)}
                instanceId="legacy-chat-file-panel"
                workingDirectory={workingDirectory}
                workspaceDirectory={workspaceDirectory}
                onFileSelect={handleFileSelect}
                onFileAdd={handleFileAdd}
              />
            </div>
            <SessionGitPanel />
            <SessionTodoPanel />
          </div>
        </>
      )}
    </div>
  );
}
