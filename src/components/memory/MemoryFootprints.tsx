"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SpinnerGap, Plus, PencilSimple, Trash } from "@/components/ui/icon";
import { useMemoryFootprints } from "@/hooks/useMemoryFootprints";
import { useTranslation } from "@/hooks/useTranslation";
import { formatRelativeTime } from "@/components/layout/chat-list-utils";
import type { TranslationKey } from "@/i18n";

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

  const MAX_LEN = 80;

  function ellipsis(text: string, max = MAX_LEN): string {
    if (text.length <= max) return text;
    return text.slice(0, max) + "…";
  }

  const handleCopy = useCallback(async (text: string, e: React.MouseEvent) => {
    await navigator.clipboard.writeText(text);
    setCopyTip({ text: t("common.copied"), x: e.clientX, y: e.clientY - 28 });
    setTimeout(() => setCopyTip(null), 1200);
  }, [t]);

  useEffect(() => {
    void loadFootprints();
  }, [loadFootprints]);

  // Intersection Observer for infinite scroll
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
    <ScrollArea className="h-full relative">
      {copyTip && (
        <div
          className="fixed z-50 px-2 py-1 text-xs bg-foreground text-background rounded shadow pointer-events-none"
          style={{ left: copyTip.x, top: copyTip.y }}
        >
          {copyTip.text}
        </div>
      )}
      <div className="relative pl-4 pr-4 py-2">
        {/* 时间线竖线 */}
        <div className="absolute left-[27px] top-3 bottom-3 w-px bg-border" />

        <div className="flex flex-col gap-0">
          {footprints.map((fp) => {
            const actionStyle = getActionStyle(fp.action);
            return (
              <div key={fp.id} className="relative flex gap-3 py-3">
                {/* 节点 */}
                <div className="relative z-10 flex items-center justify-center w-[26px] shrink-0">
                  <div
                    className={`w-3 h-3 rounded-full ${actionStyle.dotColor} ring-2 ring-background`}
                  />
                </div>

                {/* 内容 */}
                <div className="flex-1 min-w-0">
                  {/* 内容区域 */}
                  {fp.action === "replace" && fp.oldContent ? (
                    <div className="mb-2 space-y-1">
                      {/* 旧内容 */}
                      <div
                        className="text-xs text-muted-foreground line-through bg-muted/30 rounded px-2 py-0.5 cursor-pointer select-none"
                        title={fp.oldContent}
                        onDoubleClick={(e) => {
                          if (fp.oldContent) {
                            void handleCopy(fp.oldContent, e);
                          }
                        }}
                      >
                        {ellipsis(fp.oldContent)}
                      </div>
                      {/* 新内容 */}
                      <div
                        className="text-sm text-foreground bg-muted/40 rounded-md px-2.5 py-1.5 cursor-pointer select-none"
                        title={fp.content}
                        onDoubleClick={(e) => {
                          void handleCopy(fp.content, e);
                        }}
                      >
                        {ellipsis(fp.content)}
                      </div>
                    </div>
                  ) : fp.action === "remove" ? (
                    <div
                      className="text-sm text-muted-foreground line-through bg-muted/30 rounded-md px-2.5 py-1.5 mb-2 cursor-pointer select-none"
                      title={fp.content}
                      onDoubleClick={(e) => {
                        void handleCopy(fp.content, e);
                      }}
                    >
                      {ellipsis(fp.content)}
                    </div>
                  ) : (
                    <div
                      className="text-sm text-foreground bg-muted/40 rounded-md px-2.5 py-1.5 mb-2 cursor-pointer select-none"
                      title={fp.content}
                      onDoubleClick={(e) => {
                        void handleCopy(fp.content, e);
                      }}
                    >
                      {ellipsis(fp.content)}
                    </div>
                  )}

                  {/* 辅助信息 - 放在下面 */}
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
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

                  {/* 工作区路径 */}
                  {fp.workspacePath && (
                    <div className="flex items-center gap-1 mt-1.5 text-xs text-muted-foreground">
                      <span>📁</span>
                      <span className="truncate" title={fp.workspacePath}>
                        {fp.workspacePath}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Sentinel for infinite scroll */}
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
  );
}
