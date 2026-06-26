'use client';

import { useState, useEffect, useCallback } from 'react';
import path from 'path';
import { useTheme } from '@/components/layout/ThemeProvider';
import { EditView } from '@/components/layout/panels/EditView';
import {
  RenderedView,
  ImageView,
  PdfView,
  DocxView,
  UnsupportedView,
  isRenderable,
} from '@/components/layout/panels/PreviewViews';
import { DiffView } from '@/components/preview/DiffView';
import { Button } from '@/components/ui/button';
import { SpinnerGap, FloppyDisk, Code, Eye, DotsThree, ArrowSquareOut, Copy, Check, File, FolderOpen } from '@/components/ui/icon';
import { Popover, PopoverTrigger, PopoverContent, PopoverClose } from '@/components/ui/popover';
import { useFileEdit } from '@/hooks/useFileEdit';
import { useFileWatcher } from '@/hooks/useFileWatcher';
import { useTranslation } from '@/hooks/useTranslation';
import type { FilePreview, GitFileDiffResponse } from '@/types';

export function PreviewStandalone({
  filePath: initialFilePath,
  baseDir: initialBaseDir,
  mode: initialMode = 'file',
}: {
  filePath: string;
  baseDir?: string;
  mode?: 'file' | 'diff';
}) {
  const { resolvedTheme } = useTheme();
  const { t } = useTranslation();
  const isDark = resolvedTheme === 'dark';
  const [filePath, setFilePath] = useState(initialFilePath);
  const [baseDir, setBaseDir] = useState(initialBaseDir);
  const [mode, setMode] = useState<'file' | 'diff'>(initialMode);
  const isDiff = mode === 'diff';
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [diffResponse, setDiffResponse] = useState<GitFileDiffResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [mdViewMode, setMdViewMode] = useState<'preview' | 'source'>('preview');

  useEffect(() => {
    if (!window.electronAPI?.preview?.onNavigate) return;
    return window.electronAPI.preview.onNavigate((data) => {
      setFilePath(data.filePath);
      setBaseDir(data.baseDir);
      setMode(data.mode || 'file');
      document.title = data.filePath.split(/[\\/]/).pop() || data.filePath;
    });
  }, []);

  const {
    editMode,
    editContent,
    editLoading,
    editSaving,
    dirty,
    handleEnterEdit,
    handleSave,
    handleContentChange,
    resetEditState,
  } = useFileEdit({
    filePath: isDiff ? '' : filePath,
    workingDirectory: baseDir || '',
  });

  const loadPreview = useCallback(async () => {
    if (!filePath) return;
    setLoading(true);
    setError(null);
    setPreview(null);
    setDiffResponse(null);

    try {
      if (mode === 'diff') {
        const base = baseDir || '';
        const resolvedPath = path.resolve(base, filePath);
        const relPath = path.relative(base, resolvedPath);
        const res = await fetch(`/api/git/diff?dir=${encodeURIComponent(base)}&path=${encodeURIComponent(relPath)}`);
        if (!res.ok) {
          const data = await res.json();
          throw new Error(data.error || 'Failed to load diff');
        }
        setDiffResponse(await res.json());
      } else {
        const res = await fetch(
          `/api/files/preview?path=${encodeURIComponent(filePath)}&maxLines=500${baseDir ? `&baseDir=${encodeURIComponent(baseDir)}` : ''}`
        );
        if (!res.ok) {
          const data = await res.json();
          throw new Error(data.error || 'Failed to load file');
        }
        const data = await res.json();
        setPreview(data.preview);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load preview');
    } finally {
      setLoading(false);
    }
  }, [filePath, baseDir, mode]);

  useFileWatcher({
    filePath,
    baseDir,
    onChange: loadPreview,
    enabled: !!filePath && !editMode && mode === 'file',
  });

  useEffect(() => {
    if (!preview || editMode || loading) return;
    if (preview.path !== filePath) return;
    if (mode !== 'diff' && preview.type === 'text' && !isRenderable(filePath)) {
      handleEnterEdit().catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to load file');
      });
    }
  }, [preview, editMode, loading, filePath, mode, handleEnterEdit]);

  useEffect(() => {
    if (!filePath) return;
    setMdViewMode('preview');
    resetEditState();
    loadPreview();
  }, [filePath, baseDir, resetEditState, loadPreview]);

  const handleSaveWrapper = async () => {
    try {
      await handleSave();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save file');
    }
  };

  const handleCopyContent = async () => {
    const text = editMode ? editContent : (preview?.content || filePath);
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleOpenInDefault = () => {
    if (window.electronAPI?.shell?.openPath) {
      window.electronAPI.shell.openPath(filePath);
    } else {
      fetch('/api/files/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: filePath }),
      }).catch(() => {});
    }
  };

  const handleCopyPath = async () => {
    await navigator.clipboard.writeText(filePath);
  };

  const handleOpenInFileManager = () => {
    const lastSep = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
    const folderPath = lastSep >= 0 ? filePath.substring(0, lastSep) : filePath;
    if (window.electronAPI?.shell?.openPath) {
      window.electronAPI.shell.openPath(folderPath || filePath);
    } else {
      fetch('/api/files/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: folderPath || filePath }),
      }).catch(() => {});
    }
  };

  const isMarkdown = preview?.type === 'text' && isRenderable(filePath);
  const fileName = filePath.split(/[\\/]/).pop() || filePath;

  const handleMdViewModeChange = useCallback(async (mode: 'source' | 'preview') => {
    if (mode === mdViewMode) return;
    setMdViewMode(mode);
    if (mode === 'source') {
      try {
        await handleEnterEdit();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load file');
      }
    } else {
      resetEditState();
      loadPreview();
    }
  }, [mdViewMode, handleEnterEdit, resetEditState, loadPreview]);

  return (
    <div className="flex h-screen flex-col bg-background">
      {typeof window !== 'undefined' && window.electronAPI?.versions?.platform === 'darwin' && (
        <div className="h-10 shrink-0" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties} />
      )}
      <div className="flex shrink-0 items-center gap-1 px-4 py-1.5">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium flex items-center gap-1.5">
            {fileName}
            {!isDiff && dirty && <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded bg-status-warning" />}
          </p>
        </div>

        {isDiff && diffResponse && (
          <span className="flex items-center gap-2 text-xs tabular-nums">
            {diffResponse.additions > 0 && <span className="text-status-success-foreground">+{diffResponse.additions}</span>}
            {diffResponse.deletions > 0 && <span className="text-status-error-foreground">-{diffResponse.deletions}</span>}
          </span>
        )}
        {!isDiff && isMarkdown && (
          <div className="flex items-center rounded-lg bg-muted/50 p-0.5">
            <Button
              variant="ghost"
              size="sm"
              className={`h-auto px-2 py-1 ${editMode || mdViewMode === 'source' ? 'bg-primary/10 text-primary' : ''}`}
              onClick={() => handleMdViewModeChange('source')}
            >
              <Code size={14} />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className={`h-auto px-2 py-1 ${!editMode && mdViewMode === 'preview' ? 'bg-primary/10 text-primary' : ''}`}
              onClick={() => handleMdViewModeChange('preview')}
            >
              <Eye size={14} />
            </Button>
          </div>
        )}
        {!isDiff && (
          <Button variant="ghost" size="icon-sm" className="h-7 w-7" onClick={handleSaveWrapper} disabled={!dirty || editSaving}>
            <FloppyDisk size={14} />
          </Button>
        )}
        {!isDiff && (
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="icon-sm" className="h-7 w-7">
                <DotsThree size={14} />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-48 p-1">
              <PopoverClose asChild>
                <Button
                  variant="ghost"
                  className="w-full justify-between h-auto px-2 py-1.5 text-sm"
                  onClick={handleOpenInDefault}
                >
                  <span>{t('preview.openInDefault')}</span>
                  <ArrowSquareOut size={14} className="text-muted-foreground" />
                </Button>
              </PopoverClose>
              <PopoverClose asChild>
                <Button
                  variant="ghost"
                  className="w-full justify-between h-auto px-2 py-1.5 text-sm"
                  onClick={handleCopyContent}
                >
                  <span>{copied ? t('cliTools.copy') : t('preview.copyContent')}</span>
                  {copied ? (
                    <Check size={14} className="text-status-success-foreground" />
                  ) : (
                    <Copy size={14} className="text-muted-foreground" />
                  )}
                </Button>
              </PopoverClose>
              <div className="my-1 border-t border-border/40" />
              <PopoverClose asChild>
                <Button
                  variant="ghost"
                  className="w-full justify-between h-auto px-2 py-1.5 text-sm"
                  onClick={handleCopyPath}
                >
                  <span>{t('preview.copyPath')}</span>
                  <File size={14} className="text-muted-foreground" />
                </Button>
              </PopoverClose>
              <PopoverClose asChild>
                <Button
                  variant="ghost"
                  className="w-full justify-between h-auto px-2 py-1.5 text-sm"
                  onClick={handleOpenInFileManager}
                >
                  <span>{t('preview.openInFileManager')}</span>
                  <FolderOpen size={14} className="text-muted-foreground" />
                </Button>
              </PopoverClose>
            </PopoverContent>
          </Popover>
        )}
      </div>

      <div className="shrink-0 border-b border-border/40" />

      <div className="flex-1 min-h-0 overflow-auto mb-1">
        {editMode ? (
          <EditView
            key={`${filePath}-edit`}
            content={editContent}
            language={preview?.language}
            isDark={isDark}
            onChange={handleContentChange}
            onSave={handleSaveWrapper}
          />
        ) : editLoading ? (
          <div className="flex items-center justify-center py-12">
            <SpinnerGap size={20} className="animate-spin text-muted-foreground" />
          </div>
        ) : loading ? (
          <div className="flex items-center justify-center py-12">
            <SpinnerGap size={20} className="animate-spin text-muted-foreground" />
          </div>
        ) : error && filePath ? (
          <div className="px-4 py-8 text-center">
            <p className="text-sm text-destructive">{error}</p>
          </div>
        ) : isDiff ? (
          diffResponse ? <DiffView diffResponse={diffResponse} /> : null
        ) : preview ? (
          preview.type === 'unsupported' ? (
            <UnsupportedView preview={preview} />
          ) : preview.type === 'image' ? (
            <ImageView preview={preview} />
          ) : preview.type === 'pdf' ? (
            <PdfView preview={preview} />
          ) : preview.type === 'docx' ? (
            <DocxView preview={preview} />
          ) : preview.type === 'text' ? (
            isRenderable(filePath) && mdViewMode === 'preview' ? (
              <RenderedView content={preview.content!} filePath={filePath} baseDir={baseDir} />
            ) : null
          ) : null
        ) : null}
      </div>
    </div>
  );
}
