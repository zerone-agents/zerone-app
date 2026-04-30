'use client';

import { useState } from 'react';
import { ArrowLeft, CheckCircle, WarningCircle, SpinnerGap, Clock, Trash } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useCronExecutions } from '@/hooks/useCronExecutions';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';
import type { CronTask, CronExecution } from '@/types';

interface CronTaskHistoryProps {
  task: CronTask;
  onBack: () => void;
}

function extractTextOutput(raw: string): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[')) return trimmed;
  try {
    const blocks = JSON.parse(trimmed) as Array<{ type: string; text?: string }>;
    return blocks
      .filter(b => b.type === 'text' && b.text)
      .map(b => b.text!)
      .join('\n\n');
  } catch {
    return trimmed;
  }
}

function formatRelativeTime(dateStr: string): string {
  const date = new Date(dateStr.replace(' ', 'T') + 'Z');
  const now = Date.now();
  const diff = now - date.getTime();
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);

  if (minutes < 1) return '< 1m ago';
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  return `${days}d ago`;
}

function formatDuration(start: string, end: string | null): string | null {
  if (!end) return null;
  const s = new Date(start.replace(' ', 'T') + 'Z').getTime();
  const e = new Date(end.replace(' ', 'T') + 'Z').getTime();
  const diff = Math.round((e - s) / 1000);
  if (diff < 60) return `${diff}s`;
  const min = Math.floor(diff / 60);
  const sec = diff % 60;
  return `${min}m ${sec}s`;
}

function getStatusBadgeStyle(status: CronExecution['status']) {
  switch (status) {
    case 'running':
    case 'pending':
      return 'bg-status-info-muted text-status-info-foreground border-status-info-border';
    case 'succeeded':
    case 'completed':
      return 'bg-status-success-muted text-status-success-foreground border-status-success-border';
    case 'timeout':
    case 'orphaned':
      return 'bg-status-warning-muted text-status-warning-foreground border-status-warning-border';
    default:
      return 'bg-status-error-muted text-status-error-foreground border-status-error-border';
  }
}

function StatusBadge({ status }: { status: CronExecution['status'] }) {
  const { t } = useTranslation();

  const label =
    status === 'pending' ? 'Pending' :
    status === 'running' ? t('cron.executionRunning') :
    status === 'succeeded' || status === 'completed' ? t('cron.executionCompleted') :
    status === 'timeout' ? 'Timeout' :
    status === 'orphaned' ? 'Orphaned' :
    t('cron.executionFailed');

  const Icon =
    status === 'running' || status === 'pending' ? SpinnerGap :
    status === 'succeeded' || status === 'completed' ? CheckCircle :
    WarningCircle;

  return (
    <Badge variant="outline" className={cn('text-[10px] gap-1', getStatusBadgeStyle(status))}>
      <Icon size={10} className={status === 'running' ? 'animate-spin' : undefined} />
      {label}
    </Badge>
  );
}

function ExecutionItem({
  execution,
  onDelete,
}: {
  execution: CronExecution;
  onDelete: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { t } = useTranslation();
  const duration = formatDuration(execution.started_at, execution.completed_at);
  const textOutput = extractTextOutput(execution.output || '');
  const outputPreview = textOutput
    ? textOutput.length > 120
      ? textOutput.slice(0, 120) + '...'
      : textOutput
    : null;

  return (
    <div className="rounded-lg border px-3 py-2.5 transition-colors hover:bg-muted/30">
      <div className="flex items-center justify-between">
        <Button
          variant="ghost"
          size="sm"
          className="h-auto p-0 gap-2 text-left font-normal hover:bg-transparent"
          onClick={() => setExpanded(!expanded)}
        >
          <StatusBadge status={execution.status} />
          <span className="text-[11px] text-muted-foreground">
            {formatRelativeTime(execution.started_at)}
            {duration && ` (${duration})`}
          </span>
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 text-muted-foreground hover:text-destructive"
          onClick={() => onDelete(execution.id)}
        >
          <Trash size={14} />
        </Button>
      </div>

      {execution.error && (
        <p className="mt-1.5 text-xs text-destructive line-clamp-2">
          {execution.error}
        </p>
      )}

      {outputPreview && !expanded && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-1.5 h-auto p-0 w-full justify-start font-normal text-left hover:bg-transparent"
          onClick={() => setExpanded(!expanded)}
        >
          <p className="text-xs text-muted-foreground line-clamp-2 whitespace-pre-wrap">
            {outputPreview}
          </p>
        </Button>
      )}

      {expanded && textOutput && (
        <div className="mt-2 rounded-md bg-muted/50 p-2">
          <p className="text-xs font-medium text-muted-foreground mb-1">{t('cron.executionOutput')}</p>
          <pre className="text-xs leading-relaxed whitespace-pre-wrap break-all max-h-60 overflow-y-auto">
            {textOutput}
          </pre>
        </div>
      )}
    </div>
  );
}

export function CronTaskHistory({ task, onBack }: CronTaskHistoryProps) {
  const { t } = useTranslation();
  const { executions, loading, deleteExecution } = useCronExecutions(task.id);

  return (
    <div className="flex flex-col gap-3">
      <Button
        variant="ghost"
        size="sm"
        className="self-start text-xs text-muted-foreground"
        onClick={onBack}
      >
        <ArrowLeft size={14} />
        {t('cron.backToTask')}
      </Button>

      <div className="flex items-center gap-2 rounded-lg border border-border px-3 py-2">
        <Clock size={14} className="shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <p className="text-xs font-medium truncate">{task.cron}</p>
          <p className="text-[11px] text-muted-foreground line-clamp-1">{task.prompt}</p>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-muted-foreground">
          <SpinnerGap size={16} className="animate-spin" />
          <p className="text-sm">{t('common.loading')}</p>
        </div>
      ) : executions.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
          <Clock size={40} className="mb-3 opacity-50" />
          <p className="text-sm">{t('cron.noExecutions')}</p>
        </div>
      ) : (
        <div className="space-y-2">
          {executions.map((exec) => (
            <ExecutionItem key={exec.id} execution={exec} onDelete={deleteExecution} />
          ))}
        </div>
      )}
    </div>
  );
}
