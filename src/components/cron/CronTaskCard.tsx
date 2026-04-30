'use client';

import { useState, useMemo } from 'react';
import { Trash, ArrowClockwise, Lightning, DotsThree, Clock } from '@/components/ui/icon';
import { Card, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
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
import type { TranslateFn } from '@/lib/cron-human';
import { nextCronRunMs } from '@/lib/cron-parser';
import { getAgentById } from '@/lib/agent-catalog';
import type { CronTask } from '@/types';

interface CronTaskCardProps {
  task: CronTask;
  onDelete: (id: string) => void;
  onViewHistory: (id: string) => void;
  onFireNow: (id: string) => void;
  onToggle: (id: string, enabled: boolean) => void;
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
  if (firstLine.length <= 20) return firstLine;
  return firstLine.slice(0, 20) + '…';
}

export function CronTaskCard({ task, onDelete, onViewHistory, onFireNow, onToggle }: CronTaskCardProps) {
  const { t } = useTranslation();
  const tr = t as TranslateFn;
  const enabled = task.enabled !== false;

  const title = task.name || extractTitle(task.prompt);
  const scheduleLabel = cronToHuman(task.cron, tr);
  const agent = task.agentId ? getAgentById(task.agentId) : null;
  const [now] = useState(() => Date.now());

  const nextRunMs = useMemo(() =>
    task.recurring ? nextCronRunMs(task.cron, now) : null,
    [task.recurring, task.cron, now]
  );

  return (
    <Card
      className="cursor-pointer transition-colors hover:bg-muted/30"
      onClick={() => onViewHistory(task.id)}
    >
      <CardHeader className="flex flex-row items-start justify-between space-y-0 pb-0">
        <div className="flex-1 min-w-0 mr-3">
          <div className="flex items-center gap-2 mb-1">
            <CardTitle className="text-sm font-medium truncate">{title}</CardTitle>
            <Badge variant="outline" className="text-[10px] shrink-0">
              {task.recurring ? t('cron.recurring') : t('cron.oneShot')}
            </Badge>
            {agent && (
              <Badge
                className="text-[10px] shrink-0"
                style={{
                  backgroundColor: agent.iconBg,
                  color: agent.iconColor,
                  border: 'none',
                }}
              >
                {t(agent.titleKey)}
              </Badge>
            )}
          </div>
          <CardDescription className="text-xs mt-0.5 line-clamp-2">
            {task.prompt}
          </CardDescription>
        </div>
        <Switch
          size="sm"
          checked={enabled}
          onCheckedChange={(val) => onToggle(task.id, val)}
          onClick={(e) => e.stopPropagation()}
        />
      </CardHeader>

      <div className="px-6 pb-4 pt-2">
        <div className="flex items-center justify-between">
          <div className="flex flex-col gap-0.5 text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1">
              <ArrowClockwise size={11} className="shrink-0" />
              {scheduleLabel}
            </span>
            {nextRunMs && (
              <span className="flex items-center gap-1">
                <Clock size={11} className="shrink-0" />
                {t('cron.nextRun')}: {nextRunMs ? formatNextRunTime(nextRunMs, tr) : ''}
              </span>
            )}
            {!task.recurring && task.lastFiredAt && (
              <span>
                {t('cron.lastFired')}: {formatRelativeTime(task.lastFiredAt)}
              </span>
            )}
            {!task.recurring && !task.lastFiredAt && (
              <span>{t('cron.notYetFired')}</span>
            )}
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 shrink-0"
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
    </Card>
  );
}
