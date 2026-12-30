'use client';

import { Trash, ArrowClockwise, Lightning, DotsThree, Clock, PencilSimple } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { useTranslation } from '@/hooks/useTranslation';
import { cronToHuman, formatNextRunTime } from '@/lib/cron-human';
import { getOwnerPauseReasonTranslationKey } from '@/lib/cron/owner-pause-reason';
import type { TranslateFn } from '@/lib/cron-human';
import { useRemoteAgents } from '@/hooks/useRemoteAgents';
import { getAgentBranding } from '@/lib/agent-branding';
import type { CronTask } from '@/types';

interface CronTaskCardProps {
  task: CronTask;
  onDelete: (id: string) => void;
  onViewHistory: (id: string) => void;
  onEdit: (id: string) => void;
  onFireNow: (id: string) => void;
  onToggle: (id: string, enabled: boolean) => void;
  hasUnread?: boolean;
}

function formatRelativeTime(timestamp: number): string {
  const now = Date.now();
  const diff = now - timestamp;
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);

  if (minutes < 1) return '< 1m';
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  return `${days}d ago`;
}

function extractTitle(prompt: string): string {
  const firstLine = prompt.split('\n')[0];
  if (firstLine.length <= 30) return firstLine;
  return firstLine.slice(0, 30) + '…';
}

export function CronTaskCard({ task, onDelete, onViewHistory, onEdit, onFireNow, onToggle, hasUnread }: CronTaskCardProps) {
  const { t } = useTranslation();
  const { getAgentById, resolveName } = useRemoteAgents();
  const tr = t as TranslateFn;
  const hasValidationError = Boolean(task.validationError);
  const enabled = task.enabled !== false && !hasValidationError;

  const title = task.name || extractTitle(task.prompt);
  const scheduleLabel = cronToHuman(task.cron, tr);
  const agent = task.agentId ? getAgentById(task.agentId) : null;
  return (
    <div
      className={`rounded-lg border p-4 flex flex-col justify-between gap-3 transition-shadow hover:shadow-sm cursor-pointer ${hasValidationError ? 'border-destructive/50' : 'border-border/50'}`}
      onClick={() => onViewHistory(task.id)}
    >
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="text-sm font-medium truncate">{title}</span>
            {hasUnread && <span className="h-2 w-2 shrink-0 rounded-full bg-status-warning" aria-label="Unread Cron executions" />}
            {agent && (
              <Badge
                className="text-[10px] shrink-0 px-1.5 py-0"
                style={{
                  backgroundColor: getAgentBranding(agent.id).bg,
                  color: getAgentBranding(agent.id).color,
                  border: 'none',
                }}
              >
                {resolveName(agent.config.title)}
              </Badge>
            )}
          </div>
          <Switch
            size="sm"
            checked={enabled}
            disabled={hasValidationError}
            onCheckedChange={(val) => onToggle(task.id, val)}
            onClick={(e) => e.stopPropagation()}
          />
        </div>

        <p className="text-xs text-muted-foreground line-clamp-2">
          {task.prompt}
        </p>
      </div>

      <div className="space-y-1">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Clock size={14} className="shrink-0" />
          <span>{scheduleLabel}</span>
        </div>

        {task.ownerPauseReason && (
          <div className="text-xs text-status-warning" role="alert">
            {t(getOwnerPauseReasonTranslationKey(task.ownerPauseReason))}
          </div>
        )}

        {hasValidationError ? (
          <div className="text-xs text-destructive" role="alert">
            {task.validationError}
          </div>
        ) : task.nextRunAt ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <ArrowClockwise size={14} className="shrink-0" />
            <span>{t('cron.nextRun')}: {formatNextRunTime(task.nextRunAt, tr)}</span>
          </div>
        ) : task.lastFiredAt ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <ArrowClockwise size={14} className="shrink-0" />
            <span>{t('cron.lastFired')}: {formatRelativeTime(task.lastFiredAt)}</span>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <ArrowClockwise size={14} className="shrink-0" />
            <span>{t('cron.notYetFired')}</span>
          </div>
        )}

        <div className="flex items-center justify-end">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                onClick={(e) => e.stopPropagation()}
              >
                <DotsThree size={16} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={(e) => { e.stopPropagation(); onFireNow(task.id); }}>
                <Lightning size={14} />
                {t('cron.fireNow')}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={(e) => { e.stopPropagation(); onViewHistory(task.id); }}>
                <Clock size={14} />
                {t('cron.viewHistory')}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={(e) => { e.stopPropagation(); onEdit(task.id); }}>
                <PencilSimple size={14} />
                {t('cron.editTitle')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onClick={(e) => { e.stopPropagation(); onDelete(task.id); }}
              >
                <Trash size={14} />
                {t('cron.deleteTask')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  );
}
