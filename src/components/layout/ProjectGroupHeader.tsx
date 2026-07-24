"use client";

import {
  Folder,
  FolderOpen,
  NotePencil,
} from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useTranslation } from '@/hooks/useTranslation';

interface ProjectGroupHeaderProps {
  workingDirectory: string;
  displayName: string;
  isCollapsed: boolean;
  isFolderHovered: boolean;
  onToggle: () => void;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onCreateSession?: (e: React.MouseEvent) => void;
}

export function ProjectGroupHeader({
  workingDirectory,
  displayName,
  isCollapsed,
  isFolderHovered,
  onToggle,
  onMouseEnter,
  onMouseLeave,
  onCreateSession,
}: ProjectGroupHeaderProps) {
  const { t } = useTranslation();

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          className={cn(
            "flex items-center gap-1 rounded-md px-2 py-1.5 cursor-pointer select-none transition-colors min-w-0",
            "hover:bg-sidebar-accent"
          )}
          onClick={onToggle}
          onMouseEnter={onMouseEnter}
          onMouseLeave={onMouseLeave}
        >
          {isCollapsed ? (
            <Folder size={16} className="shrink-0 text-muted-foreground" />
          ) : (
            <FolderOpen size={16} className="shrink-0 text-muted-foreground" />
          )}
          <div className="flex-1 min-w-0">
            <span className="line-clamp-1 text-[13px] font-medium text-sidebar-foreground break-all">
              {displayName}
            </span>
          </div>
          {onCreateSession && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className={cn(
                    "h-5 w-5 shrink-0 text-muted-foreground hover:text-foreground transition-opacity hover:bg-transparent",
                    isFolderHovered ? "opacity-100" : "opacity-0"
                  )}
                  tabIndex={isFolderHovered ? 0 : -1}
                  onClick={onCreateSession}
                >
                  <NotePencil className="size-4" />
                  <span className="sr-only">
                    {t('chatList.newConversation')}
                  </span>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top">
                {t('chatList.newConversation')}
              </TooltipContent>
            </Tooltip>
          )}
        </div>
      </TooltipTrigger>
      {workingDirectory && workingDirectory !== "__no_project" && (
        <TooltipContent side="right" className="max-w-xs">
          <p className="text-xs break-all">{workingDirectory}</p>
        </TooltipContent>
      )}
    </Tooltip>
  );
}
