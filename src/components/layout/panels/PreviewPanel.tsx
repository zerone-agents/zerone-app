"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import path from "path";
import { useTheme } from "@/components/layout/ThemeProvider";
import { X, SpinnerGap, FloppyDisk, Code, Eye, DotsThree, ArrowSquareOut, Copy, Check, File, FolderOpen, Brain, PencilSimple } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger, PopoverContent, PopoverClose } from "@/components/ui/popover";
import { DiffView } from "@/components/preview/DiffView";
import { usePanel } from "@/hooks/usePanel";
import { useFileEdit } from "@/hooks/useFileEdit";
import { useFileWatcher } from "@/hooks/useFileWatcher";
import { useTranslation } from "@/hooks/useTranslation";
import { ResizeHandle } from "@/components/layout/ResizeHandle";
import { WorkspaceMemoryEditor } from "@/components/memory/MemoryPageContent";
import type { FilePreview as FilePreviewType, GitFileDiffResponse } from "@/types";
import { EditView } from "./EditView";
import { SearchFindBar } from "@/components/search/SearchFindBar";
import { FileSearchButton } from "@/components/search/FileSearchButton";
import { useFileSearch, useFileSearchShortcut } from "@/hooks/useFileSearch";
import { RenderedView, ImageView, PdfView, DocxView, UnsupportedView, isRenderable } from "./PreviewViews";

const PREVIEW_MIN_WIDTH = 280;
const PREVIEW_WIDTH_KEY = "zerone:preview-width";
const PREVIEW_DEFAULT_WIDTH = 480;
const MD_RENDER_LINE_LIMIT = 2000;
export function PreviewPanel({ open, maxWidth }: { open: boolean; maxWidth?: number }) {
  const { resolvedTheme } = useTheme();
  const { workingDirectory, resolveBaseDir, previewFile, previewMode, previewRevision, setPreviewFile, setPreviewOpen } = usePanel();
  const { t } = useTranslation();
  const isDark = resolvedTheme === "dark"; const isDiff = previewMode === "diff";
  const [preview, setPreview] = useState<FilePreviewType | null>(null);
  const [diffResponse, setDiffResponse] = useState<GitFileDiffResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [width, setWidthRaw] = useState(() => {
    if (typeof window === "undefined") return PREVIEW_DEFAULT_WIDTH;
    try {
      const saved = localStorage.getItem(PREVIEW_WIDTH_KEY);
      if (saved) return Math.max(PREVIEW_MIN_WIDTH, parseInt(saved, 10));
    } catch {}
    return PREVIEW_DEFAULT_WIDTH;
  });
  const [resizing, setResizing] = useState(false);
  const [renderedViewMode, setRenderedViewMode] = useState<'preview' | 'source'>('preview');
  const [mdAutoSource, setMdAutoSource] = useState(false); // banner visible?
  const [isWorkspaceMemoryEditing, setIsWorkspaceMemoryEditing] = useState(false);
  const filePath = previewFile || "";
  const isWorkspaceMemory = /[\\/]\.zerone[\\/]memories[\\/]\.workspaces[\\/]/.test(filePath) && filePath.endsWith('.md');
  const baseDir = resolveBaseDir(filePath);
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
    filePath,
    workingDirectory: baseDir,
  });
  const searchableText = editMode ? editContent : (preview?.type === 'text' ? preview.content ?? '' : '');
  const fileSearch = useFileSearch(searchableText);

  const hasMounted = useRef(false);
  const [expanded, setExpanded] = useState(open);
  useEffect(() => {
    if (!hasMounted.current) {
      hasMounted.current = true;
      return;
    }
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
    if (!hasMounted.current) return;
    const timer = setTimeout(() => setContentOpacity(open ? 1 : 0), 0);
    return () => clearTimeout(timer);
  }, [open]);

  const effectiveMax = Math.max(PREVIEW_MIN_WIDTH, maxWidth ?? 800);

  useEffect(() => {
    setWidthRaw((w) => Math.min(w, effectiveMax));
  }, [effectiveMax]);

  const setWidth = useCallback((next: number | ((prev: number) => number)) => {
    setWidthRaw((prev) => {
      const w = typeof next === "function" ? next(prev) : next;
      const clamped = Math.max(PREVIEW_MIN_WIDTH, Math.min(800, w));
      try { localStorage.setItem(PREVIEW_WIDTH_KEY, String(clamped)); } catch {}
      return clamped;
    });
  }, []);

  const handleResize = useCallback((delta: number) => {
    setWidth((w) => Math.min(effectiveMax, Math.max(PREVIEW_MIN_WIDTH, w - delta)));
  }, [effectiveMax, setWidth]);

  const handleResizeStart = useCallback(() => {
    setResizing(true);
  }, []);

  const handleResizeEnd = useCallback(() => {
    setResizing(false);
  }, []);

  const loadPreview = useCallback(async () => {
    if (!filePath) return;
    setLoading(true);
    setError(null);
    setPreview(null);
    setDiffResponse(null);
    try {
      if (isDiff) {
        const base = baseDir || "";
        const resolvedPath = path.resolve(base, filePath);
        const relPath = path.relative(base, resolvedPath);
        const searchParams = new URLSearchParams({ dir: base, path: relPath });
        if (previewRevision) searchParams.set('commit', previewRevision);
        const res = await fetch(`/api/git/diff?${searchParams.toString()}`);
        if (!res.ok) {
          const data = await res.json();
          throw new Error(data.error || "Failed to load diff");
        }
        setDiffResponse(await res.json());
      } else {
        const res = await fetch(
          `/api/files/preview?path=${encodeURIComponent(filePath)}${baseDir ? `&baseDir=${encodeURIComponent(baseDir)}` : ''}`
        );
        if (!res.ok) {
          const data = await res.json();
          throw new Error(data.error || "Failed to load file");
        }
        const data = await res.json();
        setPreview(data.preview);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load file");
    } finally {
      setLoading(false);
    }
  }, [filePath, baseDir, isDiff, previewRevision]);

  const handleExternalChange = useCallback(() => {
    if (editMode) {
      handleEnterEdit().catch(() => {});
    } else {
      loadPreview();
    }
  }, [editMode, handleEnterEdit, loadPreview]);

  useFileWatcher({
    filePath,
    baseDir,
    onChange: handleExternalChange,
    enabled: !!filePath && !isDiff,
  });

  useEffect(() => {
    if (isDiff || isWorkspaceMemory || !preview || editMode || loading) return;
    if (preview.path !== filePath) return;
    if (preview.type === 'text' && !isRenderable(filePath)) {
      handleEnterEdit().catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to load file');
      });
    }
  }, [preview, editMode, loading, filePath, isDiff, isWorkspaceMemory, handleEnterEdit]);

  useEffect(() => {
    setIsWorkspaceMemoryEditing(false);
    fileSearch.reset();
    // File search intentionally resets when the current File changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath]);

  useEffect(() => {
    if (!filePath) return;
    setRenderedViewMode('preview');
    setMdAutoSource(false);
    resetEditState();
    loadPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, baseDir, previewMode, previewRevision]);

  useEffect(() => {
    if (isWorkspaceMemory || !preview || preview.type !== 'text') return;
    if (!isRenderable(filePath)) return;
    if (!(filePath.endsWith('.md') || filePath.endsWith('.mdx'))) return;
    const lineCount = preview.line_count ?? 0;
    if (lineCount > MD_RENDER_LINE_LIMIT) {
      setRenderedViewMode('source');
      setMdAutoSource(true);
    }
  }, [preview, filePath, isWorkspaceMemory]);
  const handleCopyContent = async () => {
    const text = isDiff
      ? (diffResponse?.diff || '')
      : (editMode ? editContent : (preview?.content || filePath));
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleClose = () => {
    setPreviewFile(null);
    setPreviewOpen(false);
  };

  const handleSaveWrapper = async () => {
    try {
      await handleSave();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save file');
    }
  };

  const handleOpenInDefault = () => {
    if (window.electronAPI?.shell?.openPath) {
      window.electronAPI.shell.openPath(filePath);
    } else {
      fetch("/api/files/open", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: filePath }),
      }).catch(() => { });
    }
  };

  const handleCopyPath = async () => {
    await navigator.clipboard.writeText(filePath);
  };

  const handleCopyRelativePath = async () => {
    const relative = workingDirectory && filePath.startsWith(workingDirectory)
      ? filePath.slice(workingDirectory.length + 1)
      : filePath;
    await navigator.clipboard.writeText(relative);
  };

  const handleOpenInFileManager = () => {
    const lastSep = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
    const folderPath = lastSep >= 0 ? filePath.substring(0, lastSep) : filePath;
    if (window.electronAPI?.shell?.openPath) {
      window.electronAPI.shell.openPath(folderPath || filePath);
    } else {
      fetch("/api/files/open", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: folderPath || filePath }),
      }).catch(() => { });
    }
  };
  const handleOpenInNewWindow = () => {
    if (window.electronAPI?.preview?.open) {
      window.electronAPI.preview.open(filePath, baseDir, previewMode);
      handleClose();
    }
  };

  const isRenderableFile = preview?.type === 'text' && isRenderable(filePath);
  const isMarkdown = isRenderableFile && (filePath.endsWith('.md') || filePath.endsWith('.mdx'));

  const handleRenderedViewModeChange = useCallback(async (mode: 'source' | 'preview') => {
    if (isWorkspaceMemory && mode === 'source') return;
    if (mode === renderedViewMode) return;
    setRenderedViewMode(mode);
    setMdAutoSource(false); // user override — dismiss the auto-switch banner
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
  }, [isWorkspaceMemory, renderedViewMode, handleEnterEdit, resetEditState, loadPreview]);

  const fileName = isWorkspaceMemory
    ? t('fileTree.workspaceMemory')
    : (filePath.split(/[\\/]/).pop() || filePath);

  const openFileSearch = useCallback(() => {
    if (fileSearch.open) {
      fileSearch.close();
      return;
    }
    fileSearch.setOpen(true);
    if (isRenderableFile && renderedViewMode === 'preview') handleRenderedViewModeChange('source');
  }, [fileSearch, handleRenderedViewModeChange, isRenderableFile, renderedViewMode]);
  useFileSearchShortcut(!isDiff && !isWorkspaceMemory && preview?.type === 'text', openFileSearch, isWorkspaceMemory);


  return (
    <div
      className={`flex h-full shrink-0 overflow-hidden ${resizing ? '' : 'transition-[width] duration-200'}`}
      style={{ width: expanded ? width : 0 }}
    >
      {open && <ResizeHandle side="left" onResize={handleResize} onResizeStart={handleResizeStart} onResizeEnd={handleResizeEnd} />}
      <div
        className="relative flex h-full flex-1 flex-col overflow-hidden border-l border-border/40 bg-background transition-opacity duration-200"
        style={{ width, minWidth: width, opacity: contentOpacity }}
        onPointerDown={() => { document.body.dataset.searchSurface = 'file'; }}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center gap-1 pl-3 pr-2 py-1.5">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium flex items-center gap-1.5">
              {isWorkspaceMemory && <Brain size={14} className="shrink-0 text-muted-foreground" />}
              {fileName}
              {dirty && !isWorkspaceMemory && <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded bg-status-warning" />}
            </p>
          </div>

          {isDiff && diffResponse && (
            <span className="flex items-center gap-2 text-xs tabular-nums">
              {diffResponse.additions > 0 && <span className="text-status-success-foreground">+{diffResponse.additions}</span>}
              {diffResponse.deletions > 0 && <span className="text-status-error-foreground">-{diffResponse.deletions}</span>}
            </span>
          )}

          {isRenderableFile && !isWorkspaceMemory && (
            <div className="flex items-center rounded-lg bg-muted/50 p-0.5">
              <Button
                variant="ghost"
                size="sm"
                className={`h-auto px-2 py-1 ${editMode || renderedViewMode === 'source' ? 'bg-primary/10 text-primary' : ''}`}
                onClick={() => handleRenderedViewModeChange('source')}
              >
                <Code size={14} />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className={`h-auto px-2 py-1 ${!editMode && renderedViewMode === 'preview' ? 'bg-primary/10 text-primary' : ''}`}
                onClick={() => handleRenderedViewModeChange('preview')}
              >
                <Eye size={14} />
              </Button>
            </div>
          )}
          {isWorkspaceMemory && workingDirectory && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => setIsWorkspaceMemoryEditing((current) => !current)}
            >
              {isWorkspaceMemoryEditing ? <Eye size={14} /> : <PencilSimple size={14} />}
              {isWorkspaceMemoryEditing ? t('memory.viewProjection') : t('memory.editMemory')}
            </Button>
          )}
          {!loading && !isDiff && !isWorkspaceMemory && preview?.type === 'text' && (
            <FileSearchButton active={fileSearch.open} onClick={openFileSearch} />
          )}
          {!isDiff && !isWorkspaceMemory && (
            <Button variant="ghost" size="icon-sm" className="h-7 w-7" onClick={handleSaveWrapper} disabled={!dirty || editSaving}>
              <FloppyDisk size={14} />
              <span className="sr-only">{t('preview.save')}</span>
            </Button>
          )}
          {!isWorkspaceMemory && <Popover>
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
                  onClick={handleOpenInNewWindow}
                >
                  <span>{t('preview.openInNewWindow')}</span>
                  <ArrowSquareOut size={14} className="text-muted-foreground" />
                </Button>
              </PopoverClose>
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
                  onClick={handleCopyRelativePath}
                >
                  <span>{t('preview.copyRelativePath')}</span>
                  <Copy size={14} className="text-muted-foreground" />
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
          </Popover>}

          <Button variant="ghost" size="icon-sm" className="h-7 w-7" onClick={handleClose}>
            <X size={14} />
            <span className="sr-only">Close preview</span>
          </Button>
        </div>

        {!fileSearch.open && <div className="shrink-0 border-b border-border/40" />}

        {fileSearch.open && (
          <SearchFindBar
            inline
            query={fileSearch.query}
            onQueryChange={fileSearch.setQuery}
            current={fileSearch.index}
            total={fileSearch.ranges.length}
            onPrevious={() => fileSearch.move(-1)}
            onNext={() => fileSearch.move(1)}
            onClose={fileSearch.close}
          />
        )}

        {mdAutoSource && isMarkdown && (
          <div className="shrink-0 border-b border-status-warning/30 bg-status-warning/10 px-3 py-1.5 text-xs text-status-warning-foreground">
            {t('preview.markdownLargeAutoSource', {
              lines: preview?.line_count ?? 0,
              limit: MD_RENDER_LINE_LIMIT,
            })}
          </div>
        )}

        {/* Content */}
        <div className="flex-1 min-h-0 overflow-auto">
          {isWorkspaceMemory && isWorkspaceMemoryEditing ? (
            <WorkspaceMemoryEditor workingDirectory={workingDirectory} />
          ) : editMode ? (
            <EditView
              key={`${filePath}-edit`}
              content={editContent}
              language={preview?.language}
              isDark={isDark}
              onChange={handleContentChange}
              onSave={handleSaveWrapper}
              searchRanges={fileSearch.open ? fileSearch.ranges : []}
              activeSearchIndex={fileSearch.index}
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
            isWorkspaceMemory ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
                <Brain size={48} weight="thin" className="text-muted-foreground/40" />
                <div>
                  <p className="text-sm font-medium text-muted-foreground">{t('fileTree.workspaceMemoryEmpty')}</p>
                </div>
              </div>
            ) : (
              <div className="px-4 py-8 text-center">
                <p className="text-sm text-destructive">{error}</p>
              </div>
            )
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
            isRenderable(filePath) && renderedViewMode === 'preview' ? (
              <RenderedView content={preview.content!} filePath={filePath} baseDir={baseDir} />
            ) : null
          ) : null
          ) : null}
        </div>
      </div>
    </div>
  );
}
