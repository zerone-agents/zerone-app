"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { motion, AnimatePresence } from "motion/react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SpinnerGap, Plus, PencilSimple, Trash, X } from "@/components/ui/icon";
import { useMemoryFootprints } from "@/hooks/useMemoryFootprints";
import { useTranslation } from "@/hooks/useTranslation";
import { formatRelativeTime } from "@/components/layout/chat-list-utils";
import type { TranslationKey } from "@/i18n";
import type { MemoryFootprint } from "@/hooks/useMemoryFootprints";

function getActionStyle(action: "add" | "replace" | "remove"): {
  dotColor: string;
  badgeBg: string;
  badgeText: string;
  icon: React.ReactNode;
} {
  switch (action) {
    case "add":
      return {
        dotColor: "bg-status-success",
        badgeBg: "bg-status-success/10",
        badgeText: "text-status-success",
        icon: <Plus size={12} weight="bold" />,
      };
    case "replace":
      return {
        dotColor: "bg-status-info",
        badgeBg: "bg-status-info/10",
        badgeText: "text-status-info",
        icon: <PencilSimple size={12} weight="bold" />,
      };
    case "remove":
      return {
        dotColor: "bg-status-error",
        badgeBg: "bg-status-error/10",
        badgeText: "text-status-error",
        icon: <Trash size={12} weight="bold" />,
      };
    default:
      return {
        dotColor: "bg-muted-foreground",
        badgeBg: "bg-muted",
        badgeText: "text-muted-foreground",
        icon: null,
      };
  }
}

function getActionLabel(
  action: "add" | "replace" | "remove",
  t: (key: TranslationKey, params?: Record<string, string | number>) => string
): string {
  switch (action) {
    case "add":
      return t("memory.footprints.add");
    case "replace":
      return t("memory.footprints.replace");
    case "remove":
      return t("memory.footprints.remove");
    default:
      return action;
  }
}

function getTargetLabel(
  target: "memory" | "user" | "workspace",
  t: (key: TranslationKey, params?: Record<string, string | number>) => string
): string {
  switch (target) {
    case "memory":
      return t("memory.footprints.target.memory");
    case "user":
      return t("memory.footprints.target.user");
    case "workspace":
      return t("memory.footprints.target.workspace");
    default:
      return target;
  }
}

function getSourceLabel(
  source: "session" | "summary" | "dreaming" | null,
  t: (key: TranslationKey, params?: Record<string, string | number>) => string
): string | null {
  switch (source) {
    case "session":
      return t("memory.footprints.source.session");
    case "summary":
      return t("memory.footprints.source.summary");
    case "dreaming":
      return t("memory.footprints.source.dreaming");
    default:
      return null;
  }
}

function getSourceStyle(source: "session" | "summary" | "dreaming" | null): {
  badgeBg: string;
  badgeText: string;
} {
  switch (source) {
    case "session":
      return { badgeBg: "bg-primary/10", badgeText: "text-primary" };
    case "summary":
      return { badgeBg: "bg-status-warning/10", badgeText: "text-status-warning" };
    case "dreaming":
      return { badgeBg: "bg-status-info/10", badgeText: "text-status-info" };
    default:
      return { badgeBg: "", badgeText: "" };
  }
}

const MAX_LEN = 30;

function ellipsis(text: string, max = MAX_LEN): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + "…";
}

function DetailPanel({
  footprint,
  onClose,
  t,
}: {
  footprint: MemoryFootprint;
  onClose: () => void;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}) {
  const actionStyle = getActionStyle(footprint.action);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      className="flex flex-col h-full border-l bg-background"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <div className="flex items-center justify-between px-4 py-3 border-b shrink-0">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {(() => {
            const sourceLabel = getSourceLabel(footprint.source, t);
            const sourceStyle = getSourceStyle(footprint.source);
            return sourceLabel ? (
              <span
                className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[11px] font-medium ${sourceStyle.badgeBg} ${sourceStyle.badgeText}`}
              >
                {sourceLabel}
              </span>
            ) : null;
          })()}
          <span
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] font-medium ${actionStyle.badgeBg} ${actionStyle.badgeText}`}
          >
            {actionStyle.icon}
            {getActionLabel(footprint.action, t)}
          </span>
          <span className="text-border">·</span>
          <span title={footprint.createdAt}>
            {formatRelativeTime(footprint.createdAt, t)}
          </span>
          <span className="text-border">·</span>
          <span>{getTargetLabel(footprint.target, t)}</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded-md hover:bg-muted text-muted-foreground"
        >
          <X size={16} />
        </button>
      </div>

      <div className="flex-1 min-h-0 flex flex-col gap-3 p-4 text-sm">
        {footprint.workspacePath && (
          <div className="text-xs text-muted-foreground shrink-0">
            <span>📁 </span>
            <span className="break-all">{footprint.workspacePath}</span>
          </div>
        )}

        {footprint.action === "replace" && footprint.oldContent && (
          <div className="shrink-0">
            <div className="text-xs text-muted-foreground mb-1">
              {t("memory.footprints.replace.old")}
            </div>
            <div className="text-muted-foreground line-through bg-muted/30 rounded-md px-3 py-2 whitespace-pre-wrap break-words">
              {footprint.oldContent}
            </div>
          </div>
        )}

        <div className="flex flex-col flex-1 min-h-0">
          <div className="text-xs text-muted-foreground mb-1 shrink-0">
            {footprint.action === "replace"
              ? t("memory.footprints.replace.new")
              : getActionLabel(footprint.action, t)}
          </div>
          <div
            tabIndex={0}
            className={
              footprint.action === "remove"
                ? "flex-1 min-h-0 text-muted-foreground line-through bg-muted/30 rounded-md px-3 py-2 whitespace-pre-wrap break-words overflow-auto cursor-text outline-none focus:ring-1 focus:ring-primary/30"
                : "flex-1 min-h-0 bg-muted/40 rounded-md px-3 py-2 whitespace-pre-wrap break-words overflow-auto cursor-text outline-none focus:ring-1 focus:ring-primary/30"
            }
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "a") {
                e.preventDefault();
                const sel = window.getSelection();
                if (!sel || !e.currentTarget.firstChild) return;
                const range = document.createRange();
                range.selectNodeContents(e.currentTarget);
                sel.removeAllRanges();
                sel.addRange(range);
              }
            }}
          >
            {footprint.content}
          </div>
        </div>
      </div>
    </div>
  );
}

export function MemoryFootprints() {
  const { t } = useTranslation();
  const {
    footprints,
    loading,
    loadingMore,
    error,
    hasMore,
    loadFootprints,
    loadMore,
  } = useMemoryFootprints();
  const sentinelRef = useRef<HTMLDivElement>(null);
  const [copyTip, setCopyTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [panelVisible, setPanelVisible] = useState(false);

  const selectedFp = footprints.find((fp) => fp.id === selectedId) ?? null;

  const handleCopy = useCallback(async (text: string, e: React.MouseEvent) => {
    await navigator.clipboard.writeText(text);
    setCopyTip({ text: t("common.copied"), x: e.clientX, y: e.clientY - 28 });
    setTimeout(() => setCopyTip(null), 1200);
  }, [t]);

  useEffect(() => {
    void loadFootprints();
  }, [loadFootprints]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry.isIntersecting && hasMore && !loadingMore && !loading) {
          loadMore();
        }
      },
      { rootMargin: "100px" }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, loadingMore, loading, loadMore]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <SpinnerGap size={20} className="animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="text-sm text-destructive py-4">{error}</div>
    );
  }

  if (footprints.length === 0) {
    return (
      <div className="flex items-center justify-center py-12 text-muted-foreground text-sm">
        {t("memory.footprints.empty")}
      </div>
    );
  }

  return (
    <div className="h-full min-h-0 flex" onClick={() => { setSelectedId(null); }}>
      <div className={`h-full${panelVisible ? "" : " flex-1"}`}>
        <ScrollArea className="h-full relative">
          {copyTip && (
            <div
              className="fixed z-50 px-2 py-1 text-xs bg-foreground text-background rounded shadow pointer-events-none"
              style={{ left: copyTip.x, top: copyTip.y }}
            >
              {copyTip.text}
            </div>
          )}
          <div
            className="relative pl-4 pr-4 py-2"
            style={{ minWidth: panelVisible ? '420px' : undefined }}>
            <div className="absolute left-[27px] top-3 bottom-3 w-px bg-border" />

          <div className="flex flex-col gap-0">
            {footprints.map((fp) => {
              const actionStyle = getActionStyle(fp.action);
              const isSelected = fp.id === selectedId;
              return (
                <div key={fp.id} className="relative flex gap-3 py-3">
                  <div className="relative z-10 flex items-center justify-center w-[26px] shrink-0">
                    <div
                      className={`w-3 h-3 rounded-full ${actionStyle.dotColor} ring-2 ring-background`}
                    />
                  </div>

                  <div className="flex-1 min-w-0">
                    {fp.action === "replace" && fp.oldContent ? (
                      <div className="mb-2 space-y-1">
                        <div
                          className={`text-xs text-muted-foreground line-through bg-muted/30 rounded px-2 py-0.5 cursor-pointer select-none${isSelected ? " ring-1 ring-primary/40" : ""}`}
                          onClick={(e) => { e.stopPropagation(); setSelectedId(fp.id); setPanelVisible(true); }}
                          onDoubleClick={(e) => {
                            if (fp.oldContent) {
                              void handleCopy(fp.oldContent, e);
                            }
                          }}
                        >
                          {ellipsis(fp.oldContent)}
                        </div>
                        <div
                          className={`text-sm text-foreground bg-muted/40 rounded-md px-2.5 py-1.5 cursor-pointer select-none${isSelected ? " ring-1 ring-primary/40" : ""}`}
                          onClick={(e) => { e.stopPropagation(); setSelectedId(fp.id); setPanelVisible(true); }}
                          onDoubleClick={(e) => {
                            void handleCopy(fp.content, e);
                          }}
                        >
                          {ellipsis(fp.content)}
                        </div>
                      </div>
                    ) : fp.action === "remove" ? (
                      <div
                        className={`text-sm text-muted-foreground line-through bg-muted/30 rounded-md px-2.5 py-1.5 mb-2 cursor-pointer select-none${isSelected ? " ring-1 ring-primary/40" : ""}`}
                        onClick={(e) => { e.stopPropagation(); setSelectedId(fp.id); setPanelVisible(true); }}
                        onDoubleClick={(e) => {
                          void handleCopy(fp.content, e);
                        }}
                      >
                        {ellipsis(fp.content)}
                      </div>
                    ) : (
                      <div
                        className={`text-sm text-foreground bg-muted/40 rounded-md px-2.5 py-1.5 mb-2 cursor-pointer select-none${isSelected ? " ring-1 ring-primary/40" : ""}`}
                        onClick={(e) => { e.stopPropagation(); setSelectedId(fp.id); setPanelVisible(true); }}
                        onDoubleClick={(e) => {
                          void handleCopy(fp.content, e);
                        }}
                      >
                        {ellipsis(fp.content)}
                      </div>
                    )}

                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      {(() => {
                        const sourceLabel = getSourceLabel(fp.source, t);
                        const sourceStyle = getSourceStyle(fp.source);
                        return sourceLabel ? (
                          <span
                            className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[11px] font-medium ${sourceStyle.badgeBg} ${sourceStyle.badgeText}`}
                          >
                            {sourceLabel}
                          </span>
                        ) : null;
                      })()}
                      <span
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] font-medium ${actionStyle.badgeBg} ${actionStyle.badgeText}`}
                      >
                        {actionStyle.icon}
                        {getActionLabel(fp.action, t)}
                      </span>
                      <span className="text-border">·</span>
                      <span title={fp.createdAt}>
                        {formatRelativeTime(fp.createdAt, t)}
                      </span>
                      <span className="text-border">·</span>
                      <span>{getTargetLabel(fp.target, t)}</span>
                      {fp.workspacePath && (
                        <>
                          <span className="text-border">·</span>
                          <span
                            className="inline-flex items-center gap-1 bg-muted/40 rounded px-1.5 py-0.5 max-w-[240px] cursor-pointer select-none"
                            title={fp.workspacePath}
                            onDoubleClick={(e) => {
                              if (fp.workspacePath) {
                                void handleCopy(fp.workspacePath, e);
                              }
                            }}
                          >
                            <span>📁</span>
                            <span className="truncate">
                              {fp.workspacePath}
                            </span>
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div ref={sentinelRef} className="h-4">
            {loadingMore && (
              <div className="flex items-center justify-center py-4">
                <SpinnerGap size={16} className="animate-spin text-muted-foreground" />
              </div>
            )}
            {!hasMore && footprints.length > 0 && (
              <div className="text-center py-4 text-xs text-muted-foreground">
                {t("memory.footprints.noMore")}
              </div>
            )}
          </div>
        </div>
      </ScrollArea>
      </div>

      <AnimatePresence initial={false} onExitComplete={() => setPanelVisible(false)}>
        {selectedFp && (
          <motion.div
            className="flex-1 min-w-0"
            onClick={(e) => e.stopPropagation()}
            initial={{ opacity: 0, x: 40 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 40 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
          >
            <DetailPanel
              footprint={selectedFp}
              onClose={() => setSelectedId(null)}
              t={t}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
