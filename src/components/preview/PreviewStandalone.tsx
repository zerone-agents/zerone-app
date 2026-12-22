'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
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
import { RENAME_PATCH_UNAVAILABLE } from '@/lib/git-diff';
import { useTranslation } from '@/hooks/useTranslation';
import type { FilePreview, GitFileDiffResponse } from '@/types';
import { confirmPreviewDiscard } from '@/lib/preview-discard';
import { SecureFilePreview } from '@/components/preview/SecureFilePreview';
import { FileEditConflict } from '@/components/preview/FileEditConflict';
import { openLocalPath, parentLocalPath } from '@/lib/open-local-path';
import { previewCopyContent } from '@/lib/preview-copy-content';
import { usePreviewSourceState } from '@/hooks/usePreviewSourceState';
import { usePreviewOperationIdentity } from '@/hooks/usePreviewOperationIdentity';
import { useFileSearch, useFileSearchShortcut } from '@/hooks/useFileSearch';
import { SearchFindBar } from '@/components/search/SearchFindBar';
import { FileSearchButton } from '@/components/search/FileSearchButton';

const UNIFIED_PREVIEW = process.env.NEXT_PUBLIC_UNIFIED_PREVIEW === '1';

export function PreviewStandalone({
  filePath: initialFilePath,
  baseDir: initialBaseDir,
  mode: initialMode = 'file',
  sessionId: initialSessionId,
}: {
  filePath: string;
  baseDir?: string;
  mode?: 'file' | 'diff';
  sessionId?: string;
}) {
  const { resolvedTheme } = useTheme();
  const { t } = useTranslation();
  const isDark = resolvedTheme === 'dark';
  const [filePath, setFilePath] = useState(initialFilePath);
  const [baseDir, setBaseDir] = useState(initialBaseDir);
  const [mode, setMode] = useState<'file' | 'diff'>(initialMode);
  const [sessionId, setSessionId] = useState(initialSessionId);
  const isDiff = mode === 'diff';
  const capturePreviewOperation = usePreviewOperationIdentity(JSON.stringify([sessionId, filePath, baseDir, mode]));
  const previewLoadSequence = useRef(0);
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [diffResponse, setDiffResponse] = useState<GitFileDiffResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [sourceRevision, setSourceRevision] = useState(0);
  const sourceState = usePreviewSourceState(sessionId, filePath, sourceRevision);
  const [mdViewMode, setMdViewMode] = useState<'preview' | 'source'>('preview');

  const {
    editMode,
    editContent,
    editLoading,
    editSaving,
    dirty,
    conflictVersion,
    handleEnterEdit,
    handleSave,
    handleConflictReload,
    handleConflictOverwrite,
    handleExternalChange,
    handleContentChange,
    resetEditState,
  } = useFileEdit({
    filePath: isDiff ? '' : filePath,
    workingDirectory: baseDir || '',
    secureMode: UNIFIED_PREVIEW,
    sessionId,
  });

  const mayDiscard = useCallback(() => confirmPreviewDiscard(dirty, () => window.confirm(t('preview.discardChanges'))), [dirty, t]);

  useEffect(() => {
    if (!window.electronAPI?.preview?.onNavigate) return;
    return window.electronAPI.preview.onNavigate((data) => {
      if (!mayDiscard()) return;
      setFilePath(data.filePath);
      setBaseDir(data.baseDir);
      setMode(data.mode || 'file');
      setSessionId(data.sessionId);
      document.title = data.filePath.split(/[\\/]/).pop() || data.filePath;
    });
  }, [mayDiscard]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const loadPreview = useCallback(async () => {
    if (!filePath) return;
    if (UNIFIED_PREVIEW && mode !== 'diff') return;
    const matchesIdentity = capturePreviewOperation();
    const sequence = ++previewLoadSequence.current;
    const isCurrent = () => matchesIdentity() && sequence === previewLoadSequence.current;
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
        if (!isCurrent()) { await res.body?.cancel().catch(() => {}); return; }
        if (!res.ok) {
          const data = await res.json();
          if (data.code === RENAME_PATCH_UNAVAILABLE) {
            if (isCurrent()) setError(RENAME_PATCH_UNAVAILABLE);
            return;
          }
          throw new Error(data.error || 'Failed to load diff');
        }
        const data = await res.json();
        if (isCurrent()) setDiffResponse(data);
      } else {
        const res = await fetch(
          `/api/files/preview?path=${encodeURIComponent(filePath)}&maxLines=500${baseDir ? `&baseDir=${encodeURIComponent(baseDir)}` : ''}`
        );
        if (!isCurrent()) { await res.body?.cancel().catch(() => {}); return; }
        if (!res.ok) {
          const data = await res.json();
          throw new Error(data.error || 'Failed to load file');
        }
        const data = await res.json();
        if (isCurrent()) setPreview(data.preview);
      }
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : 'Failed to load preview');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [filePath, baseDir, mode, capturePreviewOperation]);

  useFileWatcher({
    filePath,
    baseDir,
    onChange: () => {
      if (UNIFIED_PREVIEW && editMode) { void handleExternalChange(); return; }
      setSourceRevision(value => value + 1); void loadPreview();
    },
    enabled: !!filePath && (!editMode || UNIFIED_PREVIEW) && mode === 'file',
  });

  useEffect(() => {
    if (UNIFIED_PREVIEW || !preview || editMode || loading) return;
    if (preview.path !== filePath) return;
    if (mode !== 'diff' && preview.type === 'text' && !isRenderable(filePath)) {
      handleEnterEdit().catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Failed to load file');
      });
    }
  }, [preview, editMode, loading, filePath, mode, handleEnterEdit]);

  useEffect(() => {
    setError(null);
    if (!filePath) return;
    setMdViewMode('preview');
    resetEditState();
    loadPreview();
  }, [filePath, baseDir, sessionId, resetEditState, loadPreview]);

  const handleSaveWrapper = async () => {
    const isCurrent = capturePreviewOperation();
    try {
      setError(null);
      await handleSave();
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : 'Failed to save file');
    }
  };

  const handleCopyContent = async () => {
    const text = previewCopyContent({ isDiff, diff: diffResponse?.diff, editMode, editContent, secureMode: UNIFIED_PREVIEW, secureText: sourceState.text, legacyText: preview?.content, filePath });
    if (text === undefined) return;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleOpenInDefault = () => openLocalPath(filePath);

  const handleCopyPath = async () => {
    await navigator.clipboard.writeText(filePath);
  };

  const handleOpenInFileManager = () => openLocalPath(parentLocalPath(filePath));

  const isMarkdown = UNIFIED_PREVIEW ? sourceState.editable : preview?.type === 'text' && isRenderable(filePath);
  const fileName = filePath.split(/[\\/]/).pop() || filePath;
  const searchableText = editMode ? editContent : (UNIFIED_PREVIEW ? sourceState.text ?? '' : preview?.content ?? '');
  const canSearchFile = !isDiff && (UNIFIED_PREVIEW ? sourceState.editable && (editMode || sourceState.text !== undefined) : !loading && preview?.type === 'text');
  const fileSearch = useFileSearch(searchableText);
  const resetFileSearch = fileSearch.reset;
  const openFileSearch = useCallback(() => {
    if (fileSearch.open) fileSearch.close();
    else fileSearch.setOpen(true);
  }, [fileSearch]);
  useFileSearchShortcut(canSearchFile, openFileSearch);
  useEffect(() => {
    document.body.dataset.searchSurface = 'file';
    return () => { delete document.body.dataset.searchSurface; };
  }, []);
  useEffect(() => { resetFileSearch(); }, [filePath, sessionId, resetFileSearch]);

  const handleMdViewModeChange = useCallback(async (mode: 'source' | 'preview') => {
    if (mode === mdViewMode) return;
    if (mode === 'preview' && !mayDiscard()) return;
    if (mode === 'source') {
      try {
        setError(null);
        await handleEnterEdit();
        setMdViewMode(mode);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Failed to load file');
      }
    } else {
      setMdViewMode(mode);
      resetEditState();
      loadPreview();
    }
  }, [mdViewMode, handleEnterEdit, resetEditState, loadPreview, mayDiscard]);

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
        {canSearchFile && <FileSearchButton active={fileSearch.open} onClick={openFileSearch} />}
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
                  disabled={(isDiff && !diffResponse) || (UNIFIED_PREVIEW && !isDiff && !editMode && sourceState.text === undefined)}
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
      {fileSearch.open && <SearchFindBar inline sourceSearch={!editMode} query={fileSearch.query} onQueryChange={fileSearch.setQuery} current={fileSearch.index} total={fileSearch.ranges.length} onPrevious={() => fileSearch.move(-1)} onNext={() => fileSearch.move(1)} onClose={fileSearch.close} />}
      {UNIFIED_PREVIEW && editMode && conflictVersion !== undefined && (
        <FileEditConflict currentVersion={conflictVersion} busy={editLoading || editSaving} onReload={async () => { if (mayDiscard()) await handleConflictReload(); }} onOverwrite={handleConflictOverwrite} />
      )}
      {UNIFIED_PREVIEW && !isDiff && error && <p className="px-3 py-2 text-xs text-destructive">{[t('preview.editSaveNoSpace'), t('preview.editSaveBusy'), t('preview.editSaveTooLarge'), t('preview.editSaveStreams'), t('preview.secureSaveFailed')].includes(error) ? error : t('preview.secureSourceUnavailable')}</p>}

      <div className="flex-1 min-h-0 overflow-auto mb-1">
        {editMode ? (
          <EditView
            key={`${filePath}-edit`}
            content={editContent}
            language={UNIFIED_PREVIEW ? sourceState.language : preview?.language}
            isDark={isDark}
            onChange={handleContentChange}
            onSave={handleSaveWrapper}
            searchRanges={fileSearch.open ? fileSearch.ranges : []}
            activeSearchIndex={fileSearch.index}
          />
        ) : fileSearch.open && canSearchFile ? (
          <EditView key={`${filePath}-search`} content={searchableText} language={UNIFIED_PREVIEW ? sourceState.language : preview?.language} isDark={isDark} onChange={() => {}} readOnly searchRanges={fileSearch.ranges} activeSearchIndex={fileSearch.index} />
        ) : UNIFIED_PREVIEW && !isDiff ? (
          <SecureFilePreview sessionId={sessionId} filePath={filePath} revision={sourceRevision} onOpenInDefault={handleOpenInDefault} onOpenInFileManager={handleOpenInFileManager} onEditableChange={sourceState.onEditableChange} onTextChange={sourceState.onTextChange} onLanguageChange={sourceState.onLanguageChange} onOpenFile={target => { if (mayDiscard()) { setMode('file'); setFilePath(target); } }} />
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
            <p className="text-sm text-destructive">
              {error === RENAME_PATCH_UNAVAILABLE ? t('git.renamePatchUnavailable') : error}
            </p>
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
