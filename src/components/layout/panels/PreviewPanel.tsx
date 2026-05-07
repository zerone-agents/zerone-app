"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import { useTheme } from "@/components/layout/ThemeProvider";
import { X, Copy, Check, SpinnerGap, ArrowSquareOut, FolderOpen, PencilSimple, FloppyDisk, XCircle } from "@/components/ui/icon";
import Image from "next/image";
import { Button } from "@/components/ui/button";
import { Light as SyntaxHighlighter } from "react-syntax-highlighter";
import { useThemeFamily } from "@/lib/theme/context";
import { resolveCodeTheme, resolveHljsStyle } from "@/lib/theme/code-themes";
import { Streamdown } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { createMathPlugin } from "@streamdown/math";
import { mermaid } from "@streamdown/mermaid";
import { safeCode } from "@/lib/streamdown-code";
import { usePanel } from "@/hooks/usePanel";
import { useTranslation } from "@/hooks/useTranslation";
import { ResizeHandle } from "@/components/layout/ResizeHandle";
import type { FilePreview as FilePreviewType } from "@/types";
import { EditView } from "./EditView";

const streamdownPlugins = { cjk, code: safeCode, math: createMathPlugin({ singleDollarTextMath: true }), mermaid };

type ViewMode = "source" | "rendered";

/** Extensions that support a rendered preview */
const RENDERABLE_EXTENSIONS = new Set([".md", ".mdx", ".html", ".htm"]);

function getExtension(filePath: string): string {
  const dot = filePath.lastIndexOf(".");
  return dot >= 0 ? filePath.slice(dot).toLowerCase() : "";
}

function isRenderable(filePath: string): boolean {
  return RENDERABLE_EXTENSIONS.has(getExtension(filePath));
}

function isHtml(filePath: string): boolean {
  const ext = getExtension(filePath);
  return ext === ".html" || ext === ".htm";
}

const PREVIEW_MIN_WIDTH = 320;
const PREVIEW_MAX_WIDTH = 800;
const PREVIEW_DEFAULT_WIDTH = 480;

export function PreviewPanel({ open, maxWidth }: { open: boolean; maxWidth?: number }) {
  const { resolvedTheme } = useTheme();
  const { workingDirectory, previewFile, setPreviewFile, previewViewMode, setPreviewViewMode, setPreviewOpen } = usePanel();
  const isDark = resolvedTheme === "dark";
  const [preview, setPreview] = useState<FilePreviewType | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [width, setWidth] = useState(() => Math.min(PREVIEW_DEFAULT_WIDTH, maxWidth ?? PREVIEW_MAX_WIDTH));
  const [resizing, setResizing] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [editContent, setEditContent] = useState("");
  const [editOriginal, setEditOriginal] = useState("");
  const [editLoading, setEditLoading] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [showUnsavedDialog, setShowUnsavedDialog] = useState(false);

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

  const filePath = previewFile || "";

  useEffect(() => {
    if (!filePath) return;

    if (editMode && dirty) {
      setShowUnsavedDialog(true);
      return;
    }

    setEditMode(false);
    setEditContent('');
    setDirty(false);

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

  const handleEnterEdit = async () => {
    setEditLoading(true);
    try {
      const res = await fetch(
        `/api/files/content?path=${encodeURIComponent(filePath)}${workingDirectory ? `&baseDir=${encodeURIComponent(workingDirectory)}` : ''}`
      );
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to load file');
      }
      const data = await res.json();
      setEditContent(data.content);
      setEditOriginal(data.content);
      setDirty(false);
      setEditMode(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load file for editing');
    } finally {
      setEditLoading(false);
    }
  };

  const handleSave = async () => {
    setEditSaving(true);
    try {
      const res = await fetch('/api/files/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: filePath,
          content: editContent,
          baseDir: workingDirectory,
        }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to save file');
      }
      setDirty(false);
      setEditMode(false);
      // Refresh preview
      setLoading(true);
      const previewRes = await fetch(
        `/api/files/preview?path=${encodeURIComponent(filePath)}&maxLines=500${workingDirectory ? `&baseDir=${encodeURIComponent(workingDirectory)}` : ''}`
      );
      if (previewRes.ok) {
        const data = await previewRes.json();
        setPreview(data.preview);
      }
      setLoading(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save file');
    } finally {
      setEditSaving(false);
    }
  };

  const handleCancel = () => {
    if (dirty) {
      setShowUnsavedDialog(true);
    } else {
      setEditMode(false);
      setEditContent('');
    }
  };

  const handleConfirmCancel = () => {
    setShowUnsavedDialog(false);
    setEditMode(false);
    setEditContent('');
    setDirty(false);
  };

  const handleKeepEditing = () => {
    setShowUnsavedDialog(false);
  };

  const handleContentChange = (value: string) => {
    setEditContent(value);
    setDirty(value !== editOriginal);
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

  const canRender = isRenderable(filePath);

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
              <Button variant="ghost" size="icon-sm" onClick={handleSave} disabled={editSaving}>
                <FloppyDisk size={14} />
                <span className="sr-only">Save</span>
              </Button>
              <Button variant="ghost" size="icon-sm" onClick={handleCancel}>
                <XCircle size={14} />
                <span className="sr-only">Cancel</span>
              </Button>
            </>
          ) : (
            <>
              {canRender && (
                <ViewModeToggle value={previewViewMode} onChange={setPreviewViewMode} />
              )}
              {preview?.type === 'text' && (
                <Button variant="ghost" size="icon-sm" onClick={handleEnterEdit} disabled={editLoading}>
                  <PencilSimple size={14} />
                  <span className="sr-only">Edit</span>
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
              <p className="text-sm font-medium">Unsaved Changes</p>
              <p className="mt-1 text-xs text-muted-foreground">You have unsaved changes. Discard them?</p>
              <div className="mt-4 flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={handleKeepEditing}>
                  Keep Editing
                </Button>
                <Button variant="destructive" size="sm" onClick={handleConfirmCancel}>
                  Discard
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Content */}
        <div className="flex-1 min-h-0 overflow-auto">
          {editMode ? (
            <EditView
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
              ) : previewViewMode === "rendered" && canRender ? (
                <RenderedView content={preview.content!} filePath={filePath} />
              ) : (
                <SourceView preview={preview} isDark={isDark} />
              )
            ) : null
          )}
        </div>
      </div>
    </div>
  );
}

/** Capsule toggle for Source / Preview view mode */
function ViewModeToggle({
  value,
  onChange,
}: {
  value: ViewMode;
  onChange: (v: ViewMode) => void;
}) {
  return (
    <div className="flex h-6 items-center rounded-full bg-muted p-0.5 text-[11px]">
      <Button
        variant="ghost"
        size="sm"
        className={`rounded-full px-2 py-0.5 font-medium h-auto ${value === "source"
          ? "bg-background text-foreground shadow-sm"
          : "text-muted-foreground hover:text-foreground"
          }`}
        onClick={() => onChange("source")}
      >
        Source
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className={`rounded-full px-2 py-0.5 font-medium h-auto ${value === "rendered"
          ? "bg-background text-foreground shadow-sm"
          : "text-muted-foreground hover:text-foreground"
          }`}
        onClick={() => onChange("rendered")}
      >
        Preview
      </Button>
    </div>
  );
}

/** Resolve hljs style from the current theme family + mode. */
function useDocCodeTheme(isDark: boolean) {
  const { family, families } = useThemeFamily();
  const codeTheme = resolveCodeTheme(families, family);
  return resolveHljsStyle(codeTheme, isDark);
}

/** Source code view using react-syntax-highlighter */
function SourceView({ preview, isDark }: { preview: FilePreviewType; isDark: boolean }) {
  const hljsStyle = useDocCodeTheme(isDark);
  return (
    <div className="text-xs">
      <SyntaxHighlighter
        language={preview.language || 'plaintext'}
        style={hljsStyle}
        showLineNumbers
        customStyle={{
          margin: 0,
          padding: "8px",
          borderRadius: 0,
          fontSize: "11px",
          lineHeight: "1.5",
          background: "transparent",
        }}
        lineNumberStyle={{
          minWidth: "2.5em",
          paddingRight: "8px",
          color: "var(--muted-foreground)",
          opacity: 0.5,
          userSelect: "none",
        }}
      >
        {preview.content || ''}
      </SyntaxHighlighter>
    </div>
  );
}

/** Rendered view for markdown / HTML files */
function RenderedView({
  content,
  filePath,
}: {
  content: string;
  filePath: string;
}) {
  const { t } = useTranslation();
  if (isHtml(filePath)) {
    return (
      <iframe
        srcDoc={content}
        sandbox=""
        className="h-full w-full border-0"
        title={t('docPreview.htmlPreview')}
      />
    );
  }

  // Markdown / MDX
  return (
    <div className="px-6 py-4 overflow-x-hidden break-words">
      <Streamdown
        className="size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_ul]:pl-6 [&_ol]:pl-6"
        plugins={streamdownPlugins}
      >
        {content}
      </Streamdown>
    </div>
  );
}

/** Image view for image files */
function ImageView({ preview }: { preview: FilePreviewType }) {
  if (preview.type !== 'image' || !preview.data || !preview.mimeType) {
    return null;
  }
  const src = `data:${preview.mimeType};base64,${preview.data}`;
  return (
    <div className="flex h-full items-center justify-center p-4 relative max-h-full max-w-full">
      <Image
        src={src}
        alt={preview.path.split('/').pop() || 'image'}
        className="max-h-full max-w-full object-contain"
        fill
        sizes="(max-width: 800px) 100vw, 800px"
      />
    </div>
  );
}

/** PDF view using object/embed */
function PdfView({ preview }: { preview: FilePreviewType }) {
  if (preview.type !== 'pdf' || !preview.data) {
    return null;
  }
  const src = `data:application/pdf;base64,${preview.data}`;
  return (
    <div className="h-full w-full">
      <object
        data={src}
        type="application/pdf"
        className="h-full w-full"
      >
        <embed src={src} type="application/pdf" className="h-full w-full" />
      </object>
    </div>
  );
}

/** Unsupported file type view */
function UnsupportedView({ preview }: { preview: FilePreviewType }) {
  const { t } = useTranslation();

  const handleOpenInDefault = () => {
    if (window.electronAPI?.shell?.openPath) {
      window.electronAPI.shell.openPath(preview.path);
    } else {
      fetch("/api/files/open", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: preview.path }),
      }).catch(() => { });
    }
  };

  const handleOpenFolder = () => {
    const folderPath = preview.path.substring(0, preview.path.lastIndexOf('/'));
    if (window.electronAPI?.shell?.openPath) {
      window.electronAPI.shell.openPath(folderPath || preview.path);
    } else {
      fetch("/api/files/open", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: folderPath || preview.path }),
      }).catch(() => { });
    }
  };

  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
      <p className="text-sm text-muted-foreground">{t('preview.unsupported')}</p>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" onClick={handleOpenInDefault}>
          <ArrowSquareOut size={14} className="mr-1.5" />
          {t('preview.openInDefault')}
        </Button>
        <Button variant="outline" size="sm" onClick={handleOpenFolder}>
          <FolderOpen size={14} className="mr-1.5" />
          {t('preview.openFolder')}
        </Button>
      </div>
    </div>
  );
}
