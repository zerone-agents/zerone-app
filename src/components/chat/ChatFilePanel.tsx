'use client';

import { useState, useCallback } from 'react';
import { usePanel } from '@/hooks/usePanel';
import { FileTree } from '@/components/project/FileTree';
import { useTranslation } from '@/hooks/useTranslation';
import type { TranslationKey } from '@/i18n';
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

const PANEL_WIDTH = 240;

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

export function ChatFilePanel({ open }: { open: boolean }) {
  const { workingDirectory, workspaceDirectory, previewFile, setPreviewFile, setPreviewOpen, maxPreviewWidth } = usePanel();
  const { t } = useTranslation();
  const [previewWarningOpen, setPreviewWarningOpen] = useState(false);
  const [previewWarningPath, setPreviewWarningPath] = useState('');

  const handleFileAdd = useCallback((path: string) => {
    const baseDir = (workspaceDirectory && path.startsWith(workspaceDirectory))
      ? workspaceDirectory
      : workingDirectory;
    window.dispatchEvent(new CustomEvent('attach-file-to-chat', { detail: { path, baseDir } }));
  }, [workingDirectory, workspaceDirectory]);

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

  return (
    <>
      <PreviewWarningDialog
        open={previewWarningOpen}
        onClose={() => setPreviewWarningOpen(false)}
        path={previewWarningPath}
        t={t}
      />
      <div
        className="flex h-full shrink-0 overflow-hidden transition-[width] duration-200"
        style={{ width: open ? PANEL_WIDTH : 0, minWidth: open ? PANEL_WIDTH : 0, maxWidth: open ? PANEL_WIDTH : 0 }}
      >
        <div className="flex h-full flex-1 flex-col border-l border-border/40 bg-background overflow-hidden">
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
