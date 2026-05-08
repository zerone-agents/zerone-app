"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import { useTheme } from "@/components/layout/ThemeProvider";
import { X, Copy, Check, SpinnerGap, ArrowSquareOut, PencilSimple, FloppyDisk, XCircle } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { usePanel } from "@/hooks/usePanel";
import { useFileEdit } from "@/hooks/useFileEdit";
import { useTranslation } from "@/hooks/useTranslation";
import { ResizeHandle } from "@/components/layout/ResizeHandle";
import type { FilePreview as FilePreviewType } from "@/types";
import { EditView } from "./EditView";
import {
  RenderedView,
  ImageView,
  PdfView,
  UnsupportedView,
  isRenderable,
} from "./PreviewViews";

const PREVIEW_MIN_WIDTH = 320;
const PREVIEW_MAX_WIDTH = 800;
const PREVIEW_DEFAULT_WIDTH = 480;

export function PreviewPanel({ open, maxWidth }: { open: boolean; maxWidth?: number }) {
  const { resolvedTheme } = useTheme();
  const { workingDirectory, previewFile, setPreviewFile, setPreviewOpen } = usePanel();
  const { t } = useTranslation();
  const isDark = resolvedTheme === "dark";
  const [preview, setPreview] = useState<FilePreviewType | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [width, setWidth] = useState(() => Math.min(PREVIEW_DEFAULT_WIDTH, maxWidth ?? PREVIEW_MAX_WIDTH));
  const [resizing, setResizing] = useState(false);
  const filePath = previewFile || "";
  const {
    editMode,
    editContent,
    editLoading,
    editSaving,
    dirty,
    showUnsavedDialog,
    handleEnterEdit,
    handleSave,
    handleCancel,
    handleConfirmCancel,
    handleKeepEditing,
    handleContentChange,
    resetEditState,
    setShowUnsavedDialog,
  } = useFileEdit({
    filePath,
    workingDirectory: workingDirectory || undefined,
    onPreviewRefresh: async () => {
      setLoading(true);
      const previewRes = await fetch(
        `/api/files/preview?path=${encodeURIComponent(filePath)}&maxLines=500${workingDirectory ? `&baseDir=${encodeURIComponent(workingDirectory)}` : ''}`
      );
      if (previewRes.ok) {
        const data = await previewRes.json();
        setPreview(data.preview);
      }
      setLoading(false);
    },
  });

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

  const effectiveMax = Math.max(PREVIEW_MIN_WIDTH, maxWidth ?? PREVIEW_MAX_WIDTH);

  useEffect(() => {
    setWidth((w) => Math.min(w, effectiveMax));
  }, [effectiveMax]);

  const handleResize = useCallback((delta: number) => {
    setWidth((w) => Math.min(effectiveMax, Math.max(PREVIEW_MIN_WIDTH, w - delta)));
  }, [effectiveMax]);

  const handleResizeStart = useCallback(() => {
    setResizing(true);
  }, []);

  const handleResizeEnd = useCallback(() => {
    setResizing(false);
  }, []);

  useEffect(() => {
    if (!filePath) return;

    if (editMode && dirty) {
      setShowUnsavedDialog(true);
      return;
    }

    resetEditState();

    let cancelled = false;

    async function loadPreview() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/files/preview?path=${encodeURIComponent(filePath)}&maxLines=500${workingDirectory ? `&baseDir=${encodeURIComponent(workingDirectory)}` : ''}`
        );
        if (!res.ok) {
          const data = await res.json();
          throw new Error(data.error || "Failed to load file");
        }
        const data = await res.json();
        if (!cancelled) {
          setPreview(data.preview);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load file");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    loadPreview();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, workingDirectory]);

  const handleCopyContent = async () => {
    const text = preview?.content || filePath;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleClose = () => {
    setPreviewFile(null);
    setPreviewOpen(false);
  };

  const handleEnterEditWrapper = async () => {
    try {
      await handleEnterEdit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load file for editing');
    }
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

  const fileName = filePath.split("/").pop() || filePath;

  const breadcrumb = useMemo(() => {
    const segments = filePath.split("/").filter(Boolean);
    const display = segments.slice(-3);
    const prefix = display.length < segments.length ? ".../" : "";
    return prefix + display.join("/");
  }, [filePath]);



  return (
    <div
      className={`flex h-full shrink-0 overflow-hidden ${resizing ? '' : 'transition-[width] duration-200'}`}
      style={{ width: expanded ? width : 0 }}
    >
      {open && <ResizeHandle side="left" onResize={handleResize} onResizeStart={handleResizeStart} onResizeEnd={handleResizeEnd} />}
      <div
        className="relative flex h-full flex-1 flex-col overflow-hidden border-r border-border/40 bg-background transition-opacity duration-200"
        style={{ width, minWidth: width, opacity: contentOpacity }}
      >
        {/* Header */}
        <div className="flex h-10 shrink-0 items-center gap-2 px-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">
              {fileName}
              {dirty && <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-status-warning" />}
            </p>
          </div>

          {editMode ? (
            <>
              <Button variant="ghost" size="icon-sm" onClick={handleSaveWrapper} disabled={editSaving}>
                <FloppyDisk size={14} />
                <span className="sr-only">{t('preview.save')}</span>
              </Button>
              <Button variant="ghost" size="icon-sm" onClick={handleCancel}>
                <XCircle size={14} />
                <span className="sr-only">{t('preview.cancel')}</span>
              </Button>
            </>
          ) : (
            <>
              {preview?.type === 'text' && (
                <Button variant="ghost" size="icon-sm" onClick={handleEnterEditWrapper} disabled={editLoading}>
                  <PencilSimple size={14} />
                  <span className="sr-only">{t('preview.edit')}</span>
                </Button>
              )}
              <Button variant="ghost" size="icon-sm" onClick={handleOpenInDefault}>
                <ArrowSquareOut size={14} />
              </Button>
              <Button variant="ghost" size="icon-sm" onClick={handleCopyContent}>
                {copied ? (
                  <Check size={14} className="text-status-success-foreground" />
                ) : (
                  <Copy size={14} />
                )}
                <span className="sr-only">Copy content</span>
              </Button>
            </>
          )}

          <Button variant="ghost" size="icon-sm" onClick={handleClose}>
            <X size={14} />
            <span className="sr-only">Close preview</span>
          </Button>
        </div>

        {/* Breadcrumb + language */}
        <div className="flex shrink-0 items-center gap-2 px-3 pb-2">
          <p className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground/60">
            {breadcrumb}
          </p>
          {preview && (
            <span className="shrink-0 text-[10px] text-muted-foreground/50">
              {preview.language}
            </span>
          )}
        </div>

        {/* Unsaved changes dialog */}
        {showUnsavedDialog && (
          <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/30">
            <div className="mx-4 w-full max-w-sm rounded-lg border border-border bg-background p-4 shadow-lg">
              <p className="text-sm font-medium">{t('preview.unsavedChanges')}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t('preview.discardChanges')}</p>
              <div className="mt-4 flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={handleKeepEditing}>
                  {t('preview.keepEditing')}
                </Button>
                <Button variant="destructive" size="sm" onClick={handleConfirmCancel}>
                  {t('preview.discard')}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Content */}
        <div className="flex-1 min-h-0 overflow-auto">
          {editMode ? (
            <EditView
              key={`${filePath}-edit`}
              content={editContent}
              language={preview?.language}
              isDark={isDark}
              onChange={handleContentChange}
            />
          ) : (
            loading ? (
              <div className="flex items-center justify-center py-12">
                <SpinnerGap size={20} className="animate-spin text-muted-foreground" />
              </div>
            ) : error ? (
              <div className="px-4 py-8 text-center">
                <p className="text-sm text-destructive">{error}</p>
              </div>
            ) : preview ? (
              preview.type === 'unsupported' ? (
                <UnsupportedView preview={preview} />
              ) : preview.type === 'image' ? (
                <ImageView preview={preview} />
              ) : preview.type === 'pdf' ? (
                <PdfView preview={preview} />
              ) :               preview.type === 'text' ? (
                isRenderable(filePath) ? (
                  <RenderedView content={preview.content!} filePath={filePath} />
                ) : (
                  <EditView
                    key={`${filePath}-readonly`}
                    content={preview.content || ''}
                    language={preview.language}
                    isDark={isDark}
                    onChange={() => {}}
                    readOnly={true}
                  />
                )
              ) : null
            ) : null
          )}
        </div>
      </div>
    </div>
  );
}
