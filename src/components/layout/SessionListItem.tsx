"use client";

import { AppLink } from './AppLink';
import { useCallback, useState } from "react";
import {
  Alarm,
  Archive,
  Bell,
  Folder,
  GitBranch,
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
  hasPendingApproval?: boolean;
  hasPendingQuestion?: boolean;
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
  hasPendingApproval,
  hasPendingQuestion = false,
  hasCompletedResponse,
  formatRelativeTime,
  t,
  onArchive,
  onTogglePin,
  onNavigate,
}: SessionListItemProps) {
  const isPinned = !!session.pinned;
  const pendingApproval = hasPendingApproval ?? needsApproval;
  const showPendingAlarm = pendingApproval || hasPendingQuestion;
  const pendingAlarmLabel = pendingApproval && hasPendingQuestion
    ? t('sessions.pendingApprovalAndQuestion')
    : hasPendingQuestion
      ? t('sessions.pendingQuestion')
      : t('sessions.pendingApproval');
  const workspaceName = session.working_directory?.split(/[\\/]/).filter(Boolean).pop();
  const [branch, setBranch] = useState<string | null>(null);
  const [branchLoaded, setBranchLoaded] = useState(false);

  const loadBranch = useCallback(async () => {
    if (!session.working_directory || branchLoaded) return;
    setBranchLoaded(true);
    try {
      const response = await fetch(`/api/git/status?dir=${encodeURIComponent(session.working_directory)}`);
      if (!response.ok) return;
      const status = await response.json() as { isRepo?: boolean; detached?: boolean; branch?: string | null };
      if (status.isRepo && !status.detached && status.branch) {
        setBranch(status.branch);
      }
    } catch {
      // A workspace does not need to be a Git repository.
    }
  }, [branchLoaded, session.working_directory]);

  return (
    <div className="group relative">
      <Tooltip onOpenChange={(open) => { if (open) void loadBranch(); }}>
        <TooltipTrigger asChild>
          <AppLink
            href={`/chat/${session.id}`}
            onNavigate={() => onNavigate?.(session.id)}
            className={cn(
              "relative flex items-center gap-1 rounded-md px-2 py-1.5 transition-all duration-150 min-w-0",
              isActive
                ? "bg-primary/10 text-primary font-medium"
                : "text-sidebar-foreground hover:bg-sidebar-accent focus-within:bg-sidebar-accent hover:text-sidebar-foreground"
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

        {/* Right: alarm indicator for pending question or tool approval */}
        {showPendingAlarm && (
          <span
            role="status"
            aria-label={pendingAlarmLabel}
            title={pendingAlarmLabel}
            className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-status-warning-muted text-status-warning-foreground transition-opacity group-hover:opacity-0 group-focus-within:opacity-0"
          >
            <Alarm size={12} weight="fill" aria-hidden="true" />
          </span>
        )}

        {/* Right: pin + archive */}
        <div
          className={cn(
            "absolute right-2 top-1/2 -translate-y-1/2 pl-1 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto transition-opacity",
            isActive
              ? "bg-[color-mix(in_oklab,var(--primary)_10%,var(--sidebar))]"
              : "bg-sidebar-accent"
          )}
        >
            <div className="flex items-center gap-1">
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
        </div>
          </AppLink>
        </TooltipTrigger>
        <TooltipContent side="right" className="max-w-sm p-3">
          <div className="space-y-2">
            <div className="flex items-start gap-3">
              <p className="min-w-0 flex-1 whitespace-normal break-words font-medium leading-4 text-foreground">
                {session.title}
              </p>
              <span className="shrink-0 whitespace-nowrap leading-4 text-muted-foreground">
                {formatRelativeTime(session.updated_at, t)}
              </span>
            </div>
            {workspaceName && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <Folder size={16} className="shrink-0" />
                <span className="break-all">{workspaceName}</span>
              </div>
            )}
            {branch && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <GitBranch size={16} className="shrink-0" />
                <span className="break-all">{branch}</span>
              </div>
            )}
          </div>
        </TooltipContent>
      </Tooltip>
    </div>
  );
}
