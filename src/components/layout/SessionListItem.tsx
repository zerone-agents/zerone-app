"use client";

import Link from "next/link";
import {
  useRef,
  useEffect,
  useState,
} from "react";
import {
  Archive,
  Bell,
  PushPin,
  PushPinSlash,
  Check,
} from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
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
  showArchiveConfirm: boolean;
  formatRelativeTime: (dateStr: string, t: (key: TranslationKey, params?: Record<string, string | number>) => string) => string;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
  onArchive: (e: React.MouseEvent, sessionId: string) => void;
  onConfirmArchive: (sessionId: string) => void;
  onCancelArchive: () => void;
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
  showArchiveConfirm,
  formatRelativeTime,
  t,
  onArchive,
  onConfirmArchive,
  onCancelArchive,
  onTogglePin,
  onNavigate,
}: SessionListItemProps) {
  const isPinned = !!session.pinned;
  const rootRef = useRef<HTMLDivElement>(null);
  const [canConfirm, setCanConfirm] = useState(false);
  const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (confirmTimerRef.current) {
      clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
    if (showArchiveConfirm) {
      confirmTimerRef.current = setTimeout(() => setCanConfirm(true), 100);
    } else {
      confirmTimerRef.current = setTimeout(() => setCanConfirm(false), 0);
    }
    return () => {
      if (confirmTimerRef.current) {
        clearTimeout(confirmTimerRef.current);
        confirmTimerRef.current = null;
      }
    };
  }, [showArchiveConfirm]);

  useEffect(() => {
    if (!showArchiveConfirm) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        onCancelArchive();
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [showArchiveConfirm, onCancelArchive]);

  return (
    <div className="group relative" ref={rootRef}>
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
            <span className="relative flex h-2 w-2 group-hover:opacity-0 transition-opacity">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-status-warning opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-status-warning" />
            </span>
          )}
          {!isSessionStreaming && needsApproval && (
            <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-status-warning-muted group-hover:opacity-0 transition-opacity">
              <Bell size={10} className="text-status-warning-foreground" />
            </span>
          )}
          {!isSessionStreaming && !needsApproval && hasCompletedResponse && !isActive && (
            <span className="relative inline-flex h-2 w-2 rounded-full bg-status-success group-hover:opacity-0 transition-opacity" />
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
          {!showArchiveConfirm && (
            <>
              <span className="absolute inset-0 flex items-center justify-end text-[11px] text-muted-foreground truncate opacity-100 group-hover:opacity-0 transition-opacity">
                {formatRelativeTime(session.updated_at, t)}
              </span>
              <div className="absolute right-0 top-0 flex items-center gap-1 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto transition-opacity">
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-muted-foreground hover:text-foreground hover:bg-transparent h-4 w-4 p-0"
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); onTogglePin(session.id, isPinned); }}
                  title={isPinned ? t('sessions.unpin') : t('sessions.pin')}
                >
                  {isPinned ? <PushPinSlash size={12} /> : <PushPin size={12} />}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-muted-foreground hover:text-destructive hover:bg-transparent h-4 w-4 p-0"
                  onClick={(e) => onArchive(e, session.id)}
                  disabled={isArchiving}
                  title={t('sessions.archive')}
                >
                  <Archive size={14} />
                </Button>
              </div>
            </>
          )}
          {showArchiveConfirm && (
            <div className="absolute inset-0 flex items-center justify-end">
              <Button
                variant="ghost"
                size="icon"
                className={cn(
                  "h-4 w-4 p-0",
                  canConfirm
                    ? "text-muted-foreground hover:text-destructive hover:bg-transparent"
                    : "text-muted-foreground/40 pointer-events-none"
                )}
                onClick={(e) => { e.preventDefault(); e.stopPropagation(); onConfirmArchive(session.id); }}
                disabled={!canConfirm || isArchiving}
              >
                <Check size={12} />
              </Button>
            </div>
          )}
        </div>
      </Link>
    </div>
  );
}
