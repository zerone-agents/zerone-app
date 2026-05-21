"use client";

import Link from "next/link";
import {
  Trash,
  Bell,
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
  formatRelativeTime: (dateStr: string, t: (key: TranslationKey, params?: Record<string, string | number>) => string) => string;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onDelete: (e: React.MouseEvent, sessionId: string) => void;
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
  formatRelativeTime,
  t,
  onMouseEnter,
  onMouseLeave,
  onDelete,
  onNavigate,
}: SessionListItemProps) {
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
          "flex items-center gap-1.5 rounded-md pl-2 pr-2 py-1.5 transition-all duration-150 min-w-0",
          isActive
            ? "bg-sidebar-accent text-sidebar-accent-foreground"
            : "text-sidebar-foreground hover:bg-accent/50"
        )}
      >
        <span className="relative flex h-3.5 w-3.5 shrink-0 items-center justify-center">
          {isSessionStreaming && (
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-status-warning opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-status-warning" />
            </span>
          )}
          {!isSessionStreaming && hasCompletedResponse && !isActive && (
            <span className="relative inline-flex h-2 w-2 rounded-full bg-status-success" />
          )}
          {needsApproval && !isSessionStreaming && (
            <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-status-warning-muted">
              <Bell size={10} className="text-status-warning-foreground" />
            </span>
          )}
        </span>
        <div className="flex-1 min-w-0">
          <span className="line-clamp-1 text-[13px] font-medium leading-tight break-all">
            {session.title}
          </span>
        </div>
        <div className="relative w-[38px] h-4 shrink-0">
          <span className={cn(
            "absolute inset-0 flex items-center justify-end text-[11px] text-muted-foreground/40 truncate transition-opacity",
            (isHovered || isDeleting) ? "opacity-0" : "opacity-100"
          )}>
            {formatRelativeTime(session.updated_at, t)}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className={cn(
              "absolute right-0 top-0 flex items-center justify-center text-muted-foreground/60 hover:text-destructive hover:bg-transparent transition-opacity h-4 w-4 p-0",
              (isHovered || isDeleting) ? "opacity-100" : "opacity-0 pointer-events-none"
            )}
            onClick={(e) => onDelete(e, session.id)}
            disabled={isDeleting}
          >
            <Trash size={14} />
          </Button>
        </div>
      </Link>
    </div>
  );
}
