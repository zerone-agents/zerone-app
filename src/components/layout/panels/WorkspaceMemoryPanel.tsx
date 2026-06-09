"use client";

import { useState, useEffect, useCallback } from "react";
import { X, Eye, PencilSimple, SpinnerGap } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { usePanel } from "@/hooks/usePanel";
import { useTheme } from "@/components/layout/ThemeProvider";
import { useTranslation } from "@/hooks/useTranslation";
import { ResizeHandle } from "@/components/layout/ResizeHandle";
import { EditView } from "@/components/layout/panels/EditView";
import { MarkdownContent } from "@/components/ui/markdown-content";

const PANEL_MIN_WIDTH = 320;
const PANEL_DEFAULT_WIDTH = 480;

export function WorkspaceMemoryPanel({ open }: { open: boolean }) {
  const { workingDirectory, setWorkspaceMemoryOpen } = usePanel();
  const { resolvedTheme } = useTheme();
  const { t } = useTranslation();
  const isDark = resolvedTheme === "dark";
  const [raw, setRaw] = useState("");
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const [width, setWidth] = useState(PANEL_DEFAULT_WIDTH);
  const [resizing, setResizing] = useState(false);

  useEffect(() => {
    if (!open || !workingDirectory) return;
    let cancelled = false;
    setLoading(true);
    fetch(`/api/memory?workingDirectory=${encodeURIComponent(workingDirectory)}`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        const content: string = data.workspace || "";
        setRaw(content);
        setDraft(content);
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, workingDirectory]);

  const handleClose = useCallback(() => {
    setWorkspaceMemoryOpen(false);
  }, [setWorkspaceMemoryOpen]);

  const handleSave = useCallback(async () => {
    if (!workingDirectory) return;
    setSaving(true);
    try {
      const res = await fetch("/api/memory", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: "workspace", content: draft, workingDirectory }),
      });
      if (res.ok) {
        setRaw(draft);
        setDirty(false);
        setEditing(false);
      }
    } catch {} finally {
      setSaving(false);
    }
  }, [workingDirectory, draft]);

  const handleDraftChange = useCallback((value: string) => {
    setDraft(value);
    setDirty(true);
  }, []);

  const displayContent = dirty ? draft : raw;

  if (!open) return null;

  return (
    <>
      <ResizeHandle
        side="left"
        onResize={(delta) => setWidth((w) => Math.max(PANEL_MIN_WIDTH, w - delta))}
        onResizeStart={() => setResizing(true)}
        onResizeEnd={() => setResizing(false)}
      />
      <div
        className={`flex h-full shrink-0 flex-col bg-background border-l border-border/40 overflow-hidden ${resizing ? "" : "transition-[width,min-width] duration-200"}`}
        style={{ width, minWidth: width, maxWidth: width }}
      >
        <div className="flex items-center justify-between px-3 py-2 border-b border-border/40 shrink-0">
          <h3 className="text-sm font-medium text-foreground">
            {t('fileTree.workspaceMemory')}
          </h3>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setEditing(!editing)}
            >
              {editing ? (
                <>
                  <Eye size={14} />
                  <span className="ml-1 text-xs">{t("memory.preview")}</span>
                </>
              ) : (
                <>
                  <PencilSimple size={14} />
                  <span className="ml-1 text-xs">{t("memory.edit")}</span>
                </>
              )}
            </Button>
            {editing && (
              <Button
                size="sm"
                disabled={!dirty || saving}
                onClick={() => void handleSave()}
              >
                {saving ? t("memory.saving") : t("memory.save")}
              </Button>
            )}
            <Button variant="ghost" size="icon-sm" onClick={handleClose}>
              <X size={14} />
            </Button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-hidden">
          {loading ? (
            <div className="flex items-center justify-center h-full">
              <SpinnerGap size={16} className="animate-spin text-muted-foreground" />
            </div>
          ) : editing ? (
            <div className="h-full">
              <EditView
                content={draft}
                language="markdown"
                isDark={isDark}
                onChange={handleDraftChange}
                onSave={() => void handleSave()}
              />
            </div>
          ) : (
            <div className="h-full overflow-auto px-4 py-3">
              {displayContent.trim() ? (
                <MarkdownContent variant="simple">
                  {displayContent}
                </MarkdownContent>
              ) : (
                <p className="text-sm text-muted-foreground italic">
                  {t('fileTree.workspaceMemoryEmpty')}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
