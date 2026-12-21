"use client";

import { useState, useEffect, useCallback, useRef, type ReactNode } from "react";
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
import { confirmPreviewDiscard } from '@/lib/preview-discard';
import { SecureFilePreview } from '@/components/preview/SecureFilePreview';
import { FileEditConflict } from '@/components/preview/FileEditConflict';
import { openLocalPath, parentLocalPath, relativeLocalPath } from '@/lib/open-local-path';
import { previewCopyContent } from '@/lib/preview-copy-content';
import { usePreviewSourceState } from '@/hooks/usePreviewSourceState';
import { usePreviewOperationIdentity } from '@/hooks/usePreviewOperationIdentity';
import { isWorkspaceMemoryPath } from '@/lib/workspace/path';
import type { FileSelection } from '@/lib/workspace/types';
const UNIFIED_PREVIEW = process.env.NEXT_PUBLIC_UNIFIED_PREVIEW === '1'; const PREVIEW_MIN_WIDTH = 280;
const MD_RENDER_LINE_LIMIT = 2000;

export interface FileTabPreviewProps {
  tabId: string;
  sessionId: string;
  selection: FileSelection;
  baseDir?: string;
  active: boolean;
  open: boolean;
  maxWidth: number;
  width: number;
  headerAction?: ReactNode;
  headerSpansWorkspace?: boolean;
  directoryLabel?: string;
  directoryPath?: string;
  onOpenDirectory?: () => void;
  externalResizing?: boolean;
  resizable?: boolean;
  onWidthChange?: (width: number) => void;
  onOpenExternal: () => void;
  onOpenFile: (path: string) => void;
  onClose: () => void;
  registerDiscardGuard: (tabId: string, guard: (() => boolean) | null) => void;
}

export function PreviewPanel({
  tabId,
  sessionId,
  selection,
  baseDir,
  active,
  open,
  maxWidth,
  width,
  headerAction,
  headerSpansWorkspace = false,
  directoryLabel,
  directoryPath,
  onOpenDirectory,
  externalResizing = false,
  resizable = true,
  onWidthChange,
  onOpenExternal,
  onOpenFile,
  onClose,
  registerDiscardGuard,
}: FileTabPreviewProps) {
  const { resolvedTheme } = useTheme();
  const { workingDirectory } = usePanel();
  const { t } = useTranslation();
  const isDark = resolvedTheme === "dark";
  const { currentPath: filePathProp, mode, revision } = selection;
  const isDiff = mode === "diff";
  const [preview, setPreview] = useState<FilePreviewType | null>(null);
  const [diffResponse, setDiffResponse] = useState<GitFileDiffResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false); const [sourceRevision, setSourceRevision] = useState(0);
  const [resizing, setResizing] = useState(false);
  const widthResizing = resizing || externalResizing;
  const [renderedViewMode, setRenderedViewMode] = useState<'preview' | 'source'>('preview');
  const [mdAutoSource, setMdAutoSource] = useState(false); // banner visible?
  const [isWorkspaceMemoryEditing, setIsWorkspaceMemoryEditing] = useState(false);
  const filePath = filePathProp || "";
  const sourceState = usePreviewSourceState(sessionId, filePath, sourceRevision);
  const isWorkspaceMemory = !isDiff && isWorkspaceMemoryPath(filePath);
  const capturePreviewOperation = usePreviewOperationIdentity(JSON.stringify([tabId, sessionId, filePath, baseDir, mode, revision]));
  const previewLoadSequence = useRef(0);
  const {
    editMode,
    editContent,
    editLoading,
    editSaving,
    dirty,
    conflictVersion,
    conflictKind,
    handleEnterEdit,
    handleSave,
    handleConflictReload,
    handleConflictOverwrite,
    handleExternalChange,
    handleContentChange,
    resetEditState,
  } = useFileEdit({
    filePath,
    workingDirectory: baseDir,
    secureMode: UNIFIED_PREVIEW && !isWorkspaceMemory,
    sessionId,
  });
  const searchableText = editMode ? editContent : (UNIFIED_PREVIEW ? (sourceState.text ?? '') : (preview?.type === 'text' ? preview.content ?? '' : ''));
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

  const effectiveMax = Math.max(0, maxWidth);
  const visibleWidth = Math.max(0, Math.min(width, effectiveMax));

  const handleResize = useCallback((delta: number) => {
    onWidthChange?.(Math.min(effectiveMax, Math.max(PREVIEW_MIN_WIDTH, visibleWidth - delta)));
  }, [effectiveMax, onWidthChange, visibleWidth]);

  const handleResizeStart = useCallback(() => {
    setResizing(true);
  }, []);

  const handleResizeEnd = useCallback(() => {
    setResizing(false);
  }, []);

  const loadPreview = useCallback(async () => {
    if (!filePath) return;
    if (UNIFIED_PREVIEW && !isDiff) return;
    const matchesIdentity = capturePreviewOperation();
    const sequence = ++previewLoadSequence.current;
    const isCurrent = () => matchesIdentity() && sequence === previewLoadSequence.current;
    setLoading(true);
    setError(null);
    setPreview(null);
    setDiffResponse(null);
    try {
      if (isDiff) {
        const base = baseDir || "";
        const relPath = relativeLocalPath(filePath, base).replace(/\\/g, '/');
        const searchParams = new URLSearchParams({ dir: base, path: relPath });
        if (revision) searchParams.set('commit', revision);
        const res = await fetch(`/api/git/diff?${searchParams.toString()}`);
        if (!isCurrent()) { await res.body?.cancel().catch(() => {}); return; }
        if (!res.ok) {
          const data = await res.json();
          throw new Error(data.error || "Failed to load diff");
        }
        const data = await res.json();
        if (isCurrent()) setDiffResponse(data);
      } else {
        const res = await fetch(
          `/api/files/preview?path=${encodeURIComponent(filePath)}${baseDir ? `&baseDir=${encodeURIComponent(baseDir)}` : ''}`
        );
        if (!isCurrent()) { await res.body?.cancel().catch(() => {}); return; }
        if (!res.ok) {
          const data = await res.json();
          throw new Error(data.error || "Failed to load file");
        }
        const data = await res.json();
        if (isCurrent()) setPreview(data.preview);
      }
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : "Failed to load file");
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [filePath, baseDir, isDiff, revision, capturePreviewOperation]);

  useFileWatcher({
    filePath,
    baseDir,
    onChange: () => {
      if (editMode) { void handleExternalChange(); return; }
      setSourceRevision(value => value + 1); void loadPreview();
    },
    enabled: !!filePath && !isDiff,
  });

  useEffect(() => {
    if (UNIFIED_PREVIEW || isDiff || isWorkspaceMemory || !preview || editMode || loading) return;
    if (preview.path !== filePath) return;
    if (preview.type === 'text' && !isRenderable(filePath)) {
      handleEnterEdit().catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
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
    setError(null);
    if (!filePath) return;
    setRenderedViewMode('preview');
    setMdAutoSource(false);
    resetEditState();
    loadPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, baseDir, mode, revision, sessionId]);

  useEffect(() => {
    if (UNIFIED_PREVIEW || isWorkspaceMemory || !preview || preview.type !== 'text') return;
    if (!isRenderable(filePath)) return;
    if (!(filePath.endsWith('.md') || filePath.endsWith('.mdx'))) return;
    const lineCount = preview.line_count ?? 0;
    if (lineCount > MD_RENDER_LINE_LIMIT) {
      setRenderedViewMode('source');
      setMdAutoSource(true);
    }
  }, [preview, filePath, isWorkspaceMemory]);
  const handleCopyContent = async () => {
    const text = previewCopyContent({ isDiff, diff: diffResponse?.diff, editMode, editContent, secureMode: UNIFIED_PREVIEW && !isWorkspaceMemory, secureText: sourceState.text, legacyText: preview?.content, filePath });
    if (text === undefined) return;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const mayDiscard = useCallback(() => confirmPreviewDiscard(dirty, () => window.confirm(t('preview.discardChanges'))), [dirty, t]);

  useEffect(() => {
    registerDiscardGuard(tabId, mayDiscard);
    return () => registerDiscardGuard(tabId, null);
  }, [mayDiscard, registerDiscardGuard, tabId]);

  const handleSaveWrapper = async () => {
    const isCurrent = capturePreviewOperation();
    try {
      setError(null);
      await handleSave();
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : 'Failed to save file');
    }
  };

  const handleOpenInDefault = () => openLocalPath(filePath);

  const handleCopyPath = async () => {
    await navigator.clipboard.writeText(filePath);
  };

  const handleCopyRelativePath = async () => {
    const relative = relativeLocalPath(filePath, workingDirectory);
    await navigator.clipboard.writeText(relative);
  };

  const handleOpenInFileManager = () => openLocalPath(parentLocalPath(filePath));
  const handleOpenInNewWindow = () => {
    onOpenExternal();
  };

  const isRenderableFile = UNIFIED_PREVIEW ? sourceState.editable : preview?.type === 'text' && isRenderable(filePath);
  const isMarkdown = isRenderableFile && /\.mdx?$/i.test(filePath);
  const canSearchFile = !isDiff && !isWorkspaceMemory && (UNIFIED_PREVIEW ? sourceState.editable && (editMode || sourceState.text !== undefined) : !loading && preview?.type === 'text');

  const handleRenderedViewModeChange = useCallback(async (mode: 'source' | 'preview') => {
    if (isWorkspaceMemory && mode === 'source') return;
    if (mode === renderedViewMode) return;
    if (mode === 'preview' && !mayDiscard()) return;
    setMdAutoSource(false); // user override — dismiss the auto-switch banner
    if (mode === 'source') {
      try {
        setError(null);
        await handleEnterEdit();
        setRenderedViewMode(mode);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Failed to load file');
      }
    } else {
      setRenderedViewMode(mode);
      resetEditState();
      loadPreview();
    }
  }, [isWorkspaceMemory, renderedViewMode, handleEnterEdit, resetEditState, loadPreview, mayDiscard]);

  const openFileSearch = useCallback(() => {
    if (fileSearch.open) {
      fileSearch.close();
      return;
    }
    fileSearch.setOpen(true);
  }, [fileSearch]);
  useFileSearchShortcut(canSearchFile && active, openFileSearch, isWorkspaceMemory);
  useEffect(() => {
    if (!active) return;
    document.body.dataset.searchSurface = 'file';
    return () => {
      // Only release the marker while this Tab still owns it; a marker claimed by
      // another surface (e.g. ChatView sets 'chat') must be left untouched.
      if (document.body.dataset.searchSurface === 'file') {
        delete document.body.dataset.searchSurface;
      }
    };
  }, [active]);
  return (
    <div
      data-preview-panel={tabId}
      className={`flex h-full shrink-0 ${headerSpansWorkspace ? 'overflow-visible' : 'overflow-hidden'} ${widthResizing ? '' : 'transition-[width] duration-200'}`}
      style={{ width: expanded ? visibleWidth : 0 }}
    >
      {open && resizable && <ResizeHandle side="left" onResize={handleResize} onResizeStart={handleResizeStart} onResizeEnd={handleResizeEnd} />}
      <div
        data-preview-surface={tabId}
        className={`flex h-full flex-1 flex-col bg-background transition-opacity duration-200 ${headerSpansWorkspace ? 'static overflow-visible pt-11' : 'relative overflow-hidden'}`}
        style={{ width: visibleWidth, minWidth: visibleWidth, opacity: contentOpacity }}
        onPointerDown={() => { if (active) document.body.dataset.searchSurface = 'file'; }}
      >
        {/* Header */}
        {!isWorkspaceMemory && <div
          data-preview-header
          className={headerSpansWorkspace
            ? 'absolute inset-x-0 top-0 z-30 flex h-11 shrink-0 items-center gap-1 border-b border-border/40 bg-background pl-3 pr-2'
            : 'flex shrink-0 items-center gap-1 pl-3 pr-2 py-1.5'}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {onOpenDirectory && directoryLabel ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onOpenDirectory}
                title={directoryPath}
                className="h-auto min-w-0 max-w-64 justify-start gap-1.5 px-1 py-0.5 text-[13px] font-medium text-primary/80 hover:bg-primary/5"
              >
                <FolderOpen size={14} className="shrink-0" />
                <span className="truncate font-mono">{directoryLabel}</span>
              </Button>
            ) : null}
            {dirty && !isWorkspaceMemory && <span className="inline-block h-1.5 w-1.5 rounded bg-status-warning" />}
            {isDiff && !directoryLabel && (
              <span className="truncate font-mono text-[13px]" title={filePath}>
                {relativeLocalPath(filePath, baseDir)}{revision && ` · ${revision}`}
              </span>
            )}
            {isDiff && diffResponse && (
              <span className="flex items-center gap-2 text-xs tabular-nums">
                {diffResponse.additions > 0 && <span className="text-status-success-foreground">+{diffResponse.additions}</span>}
                {diffResponse.deletions > 0 && <span className="text-status-error-foreground">-{diffResponse.deletions}</span>}
              </span>
            )}
          </div>

          {isRenderableFile && !isWorkspaceMemory && (
            <div className="flex items-center rounded-lg bg-muted/50 p-0.5">
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('preview.viewSource')}
                className={`h-auto px-2 py-1 ${editMode || renderedViewMode === 'source' ? 'bg-primary/10 text-primary' : ''}`}
                onClick={() => handleRenderedViewModeChange('source')}
              >
                <Code size={14} />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('preview.viewRendered')}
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
          {canSearchFile && (
            <FileSearchButton active={fileSearch.open} onClick={openFileSearch} />
          )}
          <div data-preview-actions className="flex items-center gap-1">
          {!isDiff && !isWorkspaceMemory && (
            <Button variant="ghost" size="icon-sm" className="h-7 w-7" onClick={handleSaveWrapper} disabled={!dirty || editSaving}>
              <FloppyDisk size={14} />
              <span className="sr-only">{t('preview.save')}</span>
            </Button>
          )}
          {!isWorkspaceMemory && <Popover>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="icon-sm" className="h-7 w-7" aria-label={t('preview.moreActions')}>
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
                  disabled={(isDiff && !diffResponse) || (UNIFIED_PREVIEW && !isDiff && !isWorkspaceMemory && !editMode && sourceState.text === undefined)}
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

          <Button variant="ghost" size="icon-sm" className="h-7 w-7" onClick={onClose}>
            <X size={14} />
            <span className="sr-only">{t('preview.closePreview')}</span>
          </Button>
          {open && headerAction}
          </div>
        </div>}

        {!fileSearch.open && !headerSpansWorkspace && !isWorkspaceMemory && <div className="shrink-0 border-b border-border/40" />}

        {fileSearch.open && (
          <SearchFindBar
            inline
            sourceSearch={!editMode}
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

        {editMode && conflictKind !== null && (
          <FileEditConflict
            currentVersion={conflictVersion ?? null}
            unavailable={conflictKind === 'unavailable'}
            canOverwrite={conflictKind === 'changed'}
            busy={editLoading || editSaving}
            onReload={async () => { if (mayDiscard()) await handleConflictReload(); }}
            onOverwrite={handleConflictOverwrite}
          />
        )}
        {UNIFIED_PREVIEW && error && <p className="px-3 py-2 text-xs text-destructive">{[t('preview.editSaveNoSpace'), t('preview.editSaveBusy'), t('preview.editSaveTooLarge'), t('preview.editSaveStreams'), t('preview.secureSaveFailed')].includes(error) ? error : t('preview.secureSourceUnavailable')}</p>}
        {/* Content */}
        <div className="flex-1 min-h-0 overflow-auto">
          {isWorkspaceMemory && isWorkspaceMemoryEditing ? (
            <WorkspaceMemoryEditor workingDirectory={workingDirectory} />
          ) : editMode ? (
            <EditView
              key={`${filePath}-edit`}
              content={editContent}
              language={UNIFIED_PREVIEW && !isWorkspaceMemory ? sourceState.language : preview?.language}
              isDark={isDark}
              onChange={handleContentChange}
              onSave={handleSaveWrapper}
              searchRanges={fileSearch.open ? fileSearch.ranges : []}
              activeSearchIndex={fileSearch.index}
            />
          ) : fileSearch.open && canSearchFile ? (
            <EditView key={`${filePath}-search`} content={searchableText} language={UNIFIED_PREVIEW ? sourceState.language : preview?.language} isDark={isDark} onChange={() => {}} readOnly searchRanges={fileSearch.ranges} activeSearchIndex={fileSearch.index} />
          ) : UNIFIED_PREVIEW && !isDiff ? (
            <SecureFilePreview sessionId={sessionId} filePath={filePath} revision={sourceRevision} onOpenInDefault={handleOpenInDefault} onOpenInFileManager={handleOpenInFileManager} onEditableChange={sourceState.onEditableChange} onTextChange={sourceState.onTextChange} onLanguageChange={sourceState.onLanguageChange} onOpenFile={onOpenFile} />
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
