"use client";

import Link from "next/link";
import {
  Archive,
  Bell,
  PushPin,
  PushPinSlash,
} from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { ChatSession } from "@/types";
import type { TranslationKey } from "@/i18n";

interface SessionListItemProps {
  session: ChatSession;
  isActive: boolean;
  isArchiving: boolean;
  isSessionStreaming: boolean;
  needsApproval: boolean;
  hasCompletedResponse: boolean;
  formatRelativeTime: (dateStr: string, t: (key: TranslationKey, params?: Record<string, string | number>) => string) => string;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
  onArchive: (e: React.MouseEvent, sessionId: string) => void;
  onTogglePin: (sessionId: string, pinned: boolean) => void;
  onNavigate?: (sessionId: string) => void;
}

export function SessionListItem({
  session,
  isActive,
  isArchiving,
  isSessionStreaming,
  needsApproval,
  hasCompletedResponse,
  formatRelativeTime,
  t,
  onArchive,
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
        className={cn(
          "flex items-center gap-1 rounded-md px-2 py-1.5 transition-all duration-150 min-w-0",
          isActive
            ? "bg-primary/10 text-primary font-medium"
            : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"
        )}
      >
        {/* Left indicator */}
        <span
          className={cn(
            "relative shrink-0 flex items-center justify-center h-3.5 w-3.5",
          )}
        >
          {isSessionStreaming && (
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-status-warning opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-status-warning" />
            </span>
          )}
          {!isSessionStreaming && needsApproval && (
            <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-status-warning-muted">
              <Bell size={10} className="text-status-warning-foreground" />
            </span>
          )}
          {!isSessionStreaming && !needsApproval && hasCompletedResponse && !isActive && (
            <span className="relative inline-flex h-2 w-2 rounded-full bg-status-success" />
          )}
        </span>

        {/* Title */}
        <div className="flex-1 min-w-0">
          <span className="line-clamp-1 text-[13px] font-medium leading-tight break-all">
            {session.title}
          </span>
        </div>

        {/* Right: timestamp + pin + delete */}
        <div className="relative w-[56px] h-4 shrink-0">
          <>
            <span className="absolute inset-0 flex items-center justify-end text-[11px] text-muted-foreground truncate opacity-100 group-hover:opacity-0 transition-opacity">
              {formatRelativeTime(session.updated_at, t)}
            </span>
            <div className="absolute right-0 top-0 flex items-center gap-1 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto transition-opacity">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="text-muted-foreground hover:text-foreground hover:bg-transparent h-4 w-4 p-0"
                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); onTogglePin(session.id, isPinned); }}
                  >
                    {isPinned ? <PushPinSlash className="size-4" /> : <PushPin className="size-4" />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top">{isPinned ? t('sessions.unpin') : t('sessions.pin')}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="text-muted-foreground hover:text-destructive hover:bg-transparent h-4 w-4 p-0"
                    onClick={(e) => onArchive(e, session.id)}
                    disabled={isArchiving}
                  >
                    <Archive className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top">{t('sessions.archive')}</TooltipContent>
              </Tooltip>
            </div>
          </>
        </div>
      </Link>
    </div>
  );
}
