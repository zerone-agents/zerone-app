'use client';

import { useState, useCallback, useEffect } from 'react';
import { usePanel } from '@/hooks/usePanel';
import { FileTree } from '@/components/project/FileTree';
import { useTranslation } from '@/hooks/useTranslation';
import type { TranslationKey } from '@/i18n';
import { ResizeHandle } from '@/components/layout/ResizeHandle';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

const MIN_PANEL_WIDTH = 240;
const FALLBACK_MAX_WIDTH = 400;
const STORAGE_KEY = 'yione:file-tree-width';

function PreviewWarningDialog({
  open,
  onClose,
  path,
  t,
}: {
  open: boolean;
  onClose: () => void;
  path: string;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}) {
  const handleOpenFolder = useCallback(() => {
    const folderPath = path.substring(0, path.lastIndexOf('/')) || path;
    if (window.electronAPI?.shell?.openPath) {
      window.electronAPI.shell.openPath(folderPath);
    } else {
      fetch("/api/files/open", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: folderPath }),
      }).catch(() => {});
    }
    onClose();
  }, [path, onClose]);

  return (
    <AlertDialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('preview.insufficientSpaceTitle')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('preview.insufficientSpace')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onClose}>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction onClick={handleOpenFolder}>{t('preview.openFolderBtn')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function ChatFilePanel({ open, maxWidth }: { open: boolean; maxWidth?: number }) {
  const { workingDirectory, workspaceDirectory, resolveBaseDir, previewFile, setPreviewFile, setPreviewOpen, maxPreviewWidth } = usePanel();
  const { t } = useTranslation();
  const effectiveMax = Math.max(MIN_PANEL_WIDTH, maxWidth ?? FALLBACK_MAX_WIDTH);

  const [previewWarningOpen, setPreviewWarningOpen] = useState(false);
  const [previewWarningPath, setPreviewWarningPath] = useState('');
  const [panelWidth, setPanelWidth] = useState(() => {
    if (typeof window === 'undefined') return MIN_PANEL_WIDTH;
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) return Math.max(MIN_PANEL_WIDTH, Math.min(FALLBACK_MAX_WIDTH, parseInt(saved, 10)));
    } catch { /* ignore */ }
    return MIN_PANEL_WIDTH;
  });
  const [resizing, setResizing] = useState(false);

  useEffect(() => {
    setPanelWidth((w) => Math.min(w, effectiveMax));
  }, [effectiveMax]);

  const handleResize = useCallback((delta: number) => {
    setPanelWidth((w) => {
      const next = Math.max(MIN_PANEL_WIDTH, Math.min(effectiveMax, w - delta));
      try { localStorage.setItem(STORAGE_KEY, String(next)); } catch { /* ignore */ }
      return next;
    });
  }, [effectiveMax]);

  const handleResizeStart = useCallback(() => {
    setResizing(true);
  }, []);

  const handleResizeEnd = useCallback(() => {
    setResizing(false);
  }, []);

  const handleFileAdd = useCallback((path: string) => {
    window.dispatchEvent(new CustomEvent('attach-file-to-chat', { detail: { path, baseDir: resolveBaseDir(path) } }));
  }, [resolveBaseDir]);

  const handleFileSelect = useCallback((path: string) => {
    if (maxPreviewWidth < 320) {
      setPreviewWarningPath(path);
      setPreviewWarningOpen(true);
      return;
    }
    if (previewFile === path) {
      setPreviewFile(null);
      setPreviewOpen(false);
    } else {
      setPreviewFile(path);
      setPreviewOpen(true);
    }
  }, [previewFile, setPreviewFile, setPreviewOpen, maxPreviewWidth]);

  const effectiveWidth = open ? panelWidth : 0;

  return (
    <>
      <PreviewWarningDialog
        open={previewWarningOpen}
        onClose={() => setPreviewWarningOpen(false)}
        path={previewWarningPath}
        t={t}
      />
      <div
        className={`flex h-full shrink-0 overflow-hidden ${resizing ? '' : 'transition-[width,min-width] duration-200'}`}
        style={{ width: effectiveWidth, minWidth: effectiveWidth, maxWidth: effectiveWidth }}
      >
        {open && <ResizeHandle side="left" onResize={handleResize} onResizeStart={handleResizeStart} onResizeEnd={handleResizeEnd} />}
        <div className="flex h-full flex-1 flex-col bg-background overflow-hidden">
          <FileTree
            workingDirectory={workingDirectory}
            workspaceDirectory={workspaceDirectory}
            onFileSelect={handleFileSelect}
            onFileAdd={handleFileAdd}
          />
        </div>
      </div>
    </>
  );
}
