"use client";

import Link from "next/link";
import {
  Trash,
  Bell,
  PushPin,
  Check,
  X,
} from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ChatSession } from "@/types";
import type { TranslationKey } from "@/i18n";

interface SessionListItemProps {
  session: ChatSession;
  isActive: boolean;
  isHovered: boolean;
  isDeleting: boolean;
  isSessionStreaming: boolean;
  needsApproval: boolean;
  hasCompletedResponse: boolean;
  showDeleteConfirm: boolean;
  formatRelativeTime: (dateStr: string, t: (key: TranslationKey, params?: Record<string, string | number>) => string) => string;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onDelete: (e: React.MouseEvent, sessionId: string) => void;
  onConfirmDelete: (sessionId: string) => void;
  onCancelDelete: () => void;
  onTogglePin: (sessionId: string, pinned: boolean) => void;
  onNavigate?: (sessionId: string) => void;
}

export function SessionListItem({
  session,
  isActive,
  isHovered,
  isDeleting,
  isSessionStreaming,
  needsApproval,
  hasCompletedResponse,
  showDeleteConfirm,
  formatRelativeTime,
  t,
  onMouseEnter,
  onMouseLeave,
  onDelete,
  onConfirmDelete,
  onCancelDelete,
  onTogglePin,
  onNavigate,
}: SessionListItemProps) {
  const isPinned = !!session.pinned;

  return (
    <div className="group relative">
      <Link
        href={`/chat/${session.id}`}
        onClick={() => {
          onNavigate?.(session.id);
        }}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        className={cn(
          "flex items-center gap-1 rounded-md pl-2 pr-2 py-1.5 transition-all duration-150 min-w-0",
          isActive
            ? "bg-sidebar-accent text-sidebar-accent-foreground"
            : "text-sidebar-foreground hover:bg-accent/50"
        )}
      >
        {/* Left indicator — same width as folder CaretRight (14px) */}
        <Button
          variant="ghost"
          size="icon"
          className={cn(
            "relative shrink-0 h-3.5 w-3.5 p-0 hover:bg-accent/50",
            isPinned ? "text-muted-foreground/70" : "text-muted-foreground/60"
          )}
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); onTogglePin(session.id, isPinned); }}
          title={isPinned ? t('sessions.unpin') : t('sessions.pin')}
        >
          {isSessionStreaming && (
            <span className={cn(
              "relative flex h-2 w-2",
              isPinned && "group-hover:opacity-0 transition-opacity"
            )}>
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-status-warning opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-status-warning" />
            </span>
          )}
          {isPinned && (
            <PushPin
              size={12}
              weight="fill"
              className={cn(
                isSessionStreaming && "absolute opacity-0 group-hover:opacity-100 transition-opacity"
              )}
            />
          )}
          {!isSessionStreaming && !isPinned && needsApproval && (
            <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-status-warning-muted">
              <Bell size={10} className="text-status-warning-foreground" />
            </span>
          )}
          {!isSessionStreaming && !isPinned && !needsApproval && hasCompletedResponse && !isActive && (
            <span className="relative inline-flex h-2 w-2 rounded-full bg-status-success" />
          )}
          {/* Hover pin overlay for unpinned */}
          {!isPinned && (
            <span className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
              <PushPin size={12} />
            </span>
          )}
        </Button>

        {/* Title */}
        <div className="flex-1 min-w-0">
          <span className="line-clamp-1 text-[13px] font-medium leading-tight break-all">
            {session.title}
          </span>
        </div>

        {/* Right: timestamp + delete */}
        <div className="relative h-4 shrink-0 flex items-center justify-end">
          {!showDeleteConfirm && (
            <>
              <span className={cn(
                "text-[11px] text-muted-foreground truncate transition-opacity",
                (isHovered || isDeleting) ? "opacity-0" : "opacity-100"
              )}>
                {formatRelativeTime(session.updated_at, t)}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className={cn(
                  "shrink-0 text-muted-foreground/60 hover:text-destructive hover:bg-transparent h-4 w-4 p-0",
                  (isHovered || isDeleting) ? "opacity-100" : "opacity-0 pointer-events-none"
                )}
                onClick={(e) => onDelete(e, session.id)}
                disabled={isDeleting}
              >
                <Trash size={14} />
              </Button>
            </>
          )}
          {showDeleteConfirm && (
            <div className="flex items-center gap-0.5">
              <Button
                variant="ghost"
                size="icon"
                className="text-destructive hover:bg-destructive/10 h-4 w-4 p-0"
                onClick={(e) => { e.preventDefault(); e.stopPropagation(); onConfirmDelete(session.id); }}
                disabled={isDeleting}
              >
                <Check size={12} />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="text-muted-foreground hover:bg-accent/50 h-4 w-4 p-0"
                onClick={(e) => { e.preventDefault(); e.stopPropagation(); onCancelDelete(); }}
              >
                <X size={12} />
              </Button>
            </div>
          )}
        </div>
      </Link>
    </div>
  );
}
