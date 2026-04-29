'use client';

import { Trash, Clock, ArrowClockwise, Lightning } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';
import { cronToHuman } from '@/lib/cron-human';
import { getAgentById } from '@/lib/agent-catalog';
import type { CronTask } from '@/types';

interface CronTaskCardProps {
  task: CronTask;
  onDelete: (id: string) => void;
  onViewHistory: (id: string) => void;
  onFireNow: (id: string) => void;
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

export function CronTaskCard({ task, onDelete, onViewHistory, onFireNow }: CronTaskCardProps) {
  const { t } = useTranslation();

  const scheduleLabel = cronToHuman(task.cron);
  const truncatedPrompt =
    task.prompt.length > 80 ? task.prompt.slice(0, 80) + '...' : task.prompt;

  const agent = task.agentId ? getAgentById(task.agentId) : null;

  return (
    <div
      className={cn(
        'group relative flex flex-col gap-2 rounded-lg border px-3 py-2.5 transition-colors cursor-pointer',
        task.recurring
          ? 'border-[var(--status-info-border)] bg-[var(--status-info-subtle)]'
          : 'border-[var(--status-warning-border)] bg-[var(--status-warning-subtle)]',
      )}
      onClick={() => onViewHistory(task.id)}
    >
      {/* Schedule line */}
      <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
        {task.recurring ? (
          <ArrowClockwise size={13} className="shrink-0 text-[var(--status-info-text)]" />
        ) : (
          <Clock size={13} className="shrink-0 text-[var(--status-warning-text)]" />
        )}
        <span className="truncate">{scheduleLabel}</span>
        {agent && (
          <span
            className="px-1.5 py-0.5 rounded text-[10px] font-medium"
            style={{
              backgroundColor: agent.iconBg,
              color: agent.iconColor,
            }}
          >
            {t(agent.titleKey)}
          </span>
        )}
      </div>

      {/* Prompt line */}
      <p className="text-xs leading-relaxed text-muted-foreground line-clamp-2">
        {truncatedPrompt}
      </p>

      {/* Meta line */}
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-muted-foreground/70">
          {task.lastFiredAt
            ? `${t('cron.lastFired')}: ${formatRelativeTime(task.lastFiredAt)}`
            : t('cron.notYetFired')}
        </span>

        <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
          <Button
            variant="ghost"
            size="icon-xs"
            title={t('cron.fireNow')}
            onClick={(e) => { e.stopPropagation(); onFireNow(task.id); }}
          >
            <Lightning size={13} className="text-[var(--status-info-text)]" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={(e) => { e.stopPropagation(); onDelete(task.id); }}
          >
            <Trash size={13} className="text-[var(--status-error-text)]" />
          </Button>
        </div>
      </div>
    </div>
  );
}
