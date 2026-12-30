'use client';

import { useState, useMemo, useRef, useEffect } from 'react';
import { useAppRouter } from '@/hooks/useAppRouter';
import { ArrowLeft, SpinnerGap, Clock, Archive, ChatCircle, Funnel, Lightning } from '@/components/ui/icon';
import { Checks, XCircle } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useCronExecutions } from '@/hooks/useCronExecutions';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';
import { MarkdownContent } from '@/components/ui/markdown-content';
import { Pagination } from './CronTaskHistoryPagination';
import { DatePicker } from './CronTaskHistoryDatePicker';
import type { CronTask, CronExecution, CronExecutionStatus } from '@/types';
import type { TranslationKey } from '@/i18n';
import { cronClient } from '@/lib/cron-client';
import { notifySessionCreated, subscribeToSessionArchived } from '@/lib/session-list-events';
import { SYSTEM_SLEEP_INTERRUPTED_REASON } from '@/lib/cron/execution-reasons';

interface CronTaskHistoryProps {
  task: CronTask;
  onBack: () => void;
}

// ── Helper Functions ──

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

function formatDate(dateStr: string): string {
  const date = new Date(dateStr.replace(' ', 'T') + 'Z');
  return `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`;
}

function formatDateTime(dateStr: string): string {
  const date = new Date(dateStr.replace(' ', 'T') + 'Z');
  const datePart = `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`;
  const timePart = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
  return `${datePart} ${timePart}`;
}

const statusColors: Record<CronExecutionStatus, string> = {
  pending: 'bg-status-info',
  running: 'bg-status-info',
  succeeded: 'bg-status-success',
  failed: 'bg-status-error',
  skipped: 'bg-status-warning',
  interrupted: 'bg-status-warning',
  timeout: 'bg-status-error',
};

const statusLabelKeys: Record<CronExecutionStatus, TranslationKey> = {
  pending: 'cron.executionPending',
  running: 'cron.executionRunning',
  succeeded: 'cron.executionCompleted',
  failed: 'cron.executionFailed',
  skipped: 'cron.executionSkipped',
  interrupted: 'cron.executionInterrupted',
  timeout: 'cron.executionTimeout',
};

function getStatusColor(status: CronExecutionStatus) {
  return statusColors[status];
}

function getExecutionErrorDisplay(error: string, t: (key: TranslationKey) => string): string {
  if (error === SYSTEM_SLEEP_INTERRUPTED_REASON) return t('cron.executionInterruptedBySleep');
  return error;
}

function isUnreadTerminalExecution(execution: CronExecution): boolean {
  return !execution.read_at && ['succeeded', 'failed', 'interrupted', 'timeout'].includes(execution.status);
}

function StatusBadge({ status }: { status: CronExecution['status'] }) {
  const { t } = useTranslation();

  const label = t(statusLabelKeys[status]);

  return (
    <Badge variant="outline" className="border-border bg-transparent px-2 py-0.5 text-xs text-muted-foreground">
      {label}
    </Badge>
  );
}

export function CronTaskHistory({ task, onBack }: CronTaskHistoryProps) {
  const { t } = useTranslation();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const {
    executions,
    loading,
    page,
    pageSize,
    total,
    totalPages,
    dates: availableDates,
    setPageSize,
    goToPage,
    reload,
    archiveExecution,
    archiveAllExecutions,
  } = useCronExecutions(task.id, unreadOnly, selectedDate);
  const router = useAppRouter();
  const [manuallySelected, setManuallySelected] = useState<CronExecution | null>(null);
  const [readExecutionIds, setReadExecutionIds] = useState<Set<string>>(new Set());
  const dateRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => subscribeToSessionArchived(() => {
    setManuallySelected(null);
    void reload(true);
  }), [reload]);

  const selectedExecution = manuallySelected ?? (executions.length > 0 ? executions[0] : null);

  const visibleExecutions = executions;
  const groupedExecutions = useMemo(() => {
    const groups: Record<string, CronExecution[]> = {};
    const sorted = [...visibleExecutions].sort((a, b) => {
      const aTime = new Date(a.started_at.replace(' ', 'T') + 'Z').getTime();
      const bTime = new Date(b.started_at.replace(' ', 'T') + 'Z').getTime();
      return bTime - aTime; // Descending
    });
    sorted.forEach(exec => {
      const dateKey = formatDate(exec.started_at);
      if (!groups[dateKey]) groups[dateKey] = [];
      groups[dateKey].push(exec);
    });
    return groups;
  }, [visibleExecutions]);

  const groupedDates = useMemo(() => Object.keys(groupedExecutions), [groupedExecutions]);

  const handleDateSelect = (date: string) => {
    setManuallySelected(null);
    setSelectedDate(date);
    const element = dateRefs.current[date];
    if (element) {
      element.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const selectedOutput = selectedExecution ? extractTextOutput(selectedExecution.output || '') : '';
  const selectExecution = async (execution: CronExecution) => {
    setManuallySelected(execution);
    if (!isUnreadTerminalExecution(execution) || readExecutionIds.has(execution.id)) return;
    setReadExecutionIds((ids) => new Set(ids).add(execution.id));
    await cronClient.markExecutionRead(execution.id);
  };
  const markAllRead = async () => {
    await cronClient.markTaskExecutionsRead(task.id);
    setReadExecutionIds(new Set(executions.filter(isUnreadTerminalExecution).map((execution) => execution.id)));
  };
  const fireNow = async () => {
    await cronClient.fireNow(task.id);
  };
  const cancelExecution = async (executionId: string) => {
    await cronClient.cancelExecution(executionId);
    await reload(true);
  };
  const continueChat = async (execution: CronExecution) => {
    if (!execution.session_id) return;
    if (task.ownerSessionId) {
      // Owner-bound execution points at the real chat: open it directly without
      // un-hiding or mutating workspace state.
      await cronClient.markExecutionRead(execution.id);
      router.push(`/chat/${execution.session_id}`);
      return;
    }
    const [response] = await Promise.all([
      fetch(`/api/chat/sessions/${execution.session_id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hidden: false, restore_workspace: true }),
      }),
      cronClient.markExecutionRead(execution.id),
    ]);
    if (response.ok) {
      notifySessionCreated();
      router.push(`/chat/${execution.session_id}`);
    }
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-4 px-4 py-3 border-b shrink-0">
        <Button
          variant="ghost"
          size="sm"
          className="text-xs text-muted-foreground"
          onClick={onBack}
        >
          <ArrowLeft size={14} className="mr-1" />
          {t('cron.backToTask')}
        </Button>

        {/* Task Name */}
        <div className="flex items-center gap-1.5 min-w-0">
          <p className="text-sm font-medium truncate max-w-[200px]">{task.name || task.prompt}</p>
        </div>

        <DatePicker
          dates={availableDates}
          selectedDate={selectedDate}
          onSelect={handleDateSelect}
          onClear={() => {
            setManuallySelected(null);
            setSelectedDate(null);
          }}
          placeholder={t('cron.allDates')}
        />
        <Button
          type="button"
          variant={unreadOnly ? 'secondary' : 'outline'}
          size="sm"
          aria-pressed={unreadOnly}
          onClick={() => {
            setManuallySelected(null);
            setUnreadOnly((value) => !value);
          }}
        >
          <Funnel size={14} className="mr-1" />
          Unread
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => { void markAllRead(); }}>
          <Checks size={14} className="mr-1" />
          Mark all read
        </Button>
        <Button type="button" variant="ghost" size="sm" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={executions.length === 0} onClick={() => { void archiveAllExecutions(); }}>
          <Archive size={14} className="mr-1" />
          {t('cron.archiveAllExecutions')}
        </Button>
        <Button type="button" size="sm" className="ml-auto gap-1" onClick={() => { void fireNow(); }}>
          <Lightning size={16} />
          {t('cron.fireNow')}
        </Button>
      </div>

      {/* Main Content */}
      <div className="flex flex-1 overflow-hidden">
        {/* Left: Timeline (60%) */}
        <div className="w-[60%] overflow-y-auto border-r">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-muted-foreground">
              <SpinnerGap size={16} className="animate-spin" />
              <p className="text-sm">{t('common.loading')}</p>
            </div>
          ) : executions.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-muted-foreground">
              <Clock size={40} className="mb-3 opacity-50" />
              <p className="text-sm">{t('cron.noExecutions')}</p>
            </div>
          ) : (
            <div className="px-4 py-4">
              {groupedDates.map(date => (
                <div key={date} ref={el => { dateRefs.current[date] = el; }}>
                  {/* Date Header */}
                  <h3 className="text-base font-medium text-foreground mb-3">{date}</h3>

                  {/* Timeline Items */}
                  <div className="relative pl-7">
                    <div className="absolute left-[7px] top-3 bottom-0 w-px bg-border" />

                    {groupedExecutions[date].map((exec, index) => (
                      <div
                        key={exec.id}
                        onClick={() => { void selectExecution(exec); }}
                        className={cn(
                          'relative pb-2 cursor-pointer group',
                          index === groupedExecutions[date].length - 1 && 'pb-0'
                        )}
                      >
                        <div className="absolute left-[-25px] top-[14px] z-10">
                          <div className={cn(
                            'w-2 h-2 rounded-full ring-4 ring-background',
                            getStatusColor(exec.status)
                          )} />
                        </div>

                        <div
                          className={cn(
                            'rounded-lg px-3 py-2 transition-all',
                            selectedExecution?.id === exec.id
                              ? 'bg-primary/5 shadow-sm'
                              : 'bg-card hover:bg-muted/30'
                          )}
                        >
                          {/* Date + Time + Status */}
                          <div className="flex items-center gap-2">
                            <span className="text-xs text-muted-foreground">
                              {formatDateTime(exec.started_at)}
                            </span>
                            <StatusBadge status={exec.status} />
                            {(exec.coalesced_count ?? 1) > 1 && (
                              <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                                {t('cron.coalescedCount', { count: exec.coalesced_count ?? 1 })}
                              </Badge>
                            )}
                            {isUnreadTerminalExecution(exec) && !readExecutionIds.has(exec.id) && <span className="h-2 w-2 rounded-full bg-status-warning" aria-label="Unread execution" />}
                            <div className="ml-auto flex items-center gap-1" onClick={(event) => event.stopPropagation()}>
                              {(exec.status === 'pending' || exec.status === 'running') && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button type="button" variant="ghost" size="icon" className="size-6 text-muted-foreground hover:text-foreground" aria-label={t('cron.cancelExecution')} onClick={() => { void cancelExecution(exec.id); }}>
                                      <XCircle size={14} />
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent side="top">{t('cron.cancelExecution')}</TooltipContent>
                                </Tooltip>
                              )}
                              {exec.session_id && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button type="button" variant="ghost" size="icon" className="size-6 text-muted-foreground hover:text-foreground" aria-label={t('cron.continueChat')} onClick={() => { void continueChat(exec); }}>
                                      <ChatCircle size={14} />
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent side="top">{t('cron.continueChat')}</TooltipContent>
                                </Tooltip>
                              )}
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button type="button" variant="ghost" size="icon" className="size-6 text-muted-foreground hover:text-foreground" aria-label={t('cron.archiveExecution')} onClick={() => { void archiveExecution(exec.id).then(() => setManuallySelected(null)); }}>
                                    <Archive size={14} />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent side="top">{t('cron.archiveExecution')}</TooltipContent>
                              </Tooltip>
                            </div>
                          </div>

                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
              {/* Pagination */}
              {total > 0 && (
                <Pagination
                  page={page}
                  totalPages={totalPages}
                  pageSize={pageSize}
                  total={total}
                  onPageChange={goToPage}
                  onPageSizeChange={setPageSize}
                  loading={loading}
                />
              )}
            </div>
          )}
        </div>

        {/* Right: Detail Panel (40%) */}
        <div className="w-[40%] overflow-y-auto bg-muted/20">
          {selectedExecution ? (
            <div className="space-y-3 p-4">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <StatusBadge status={selectedExecution.status} />
                {(selectedExecution.coalesced_count ?? 1) > 1 && (
                  <Badge variant="secondary">{t('cron.coalescedCount', { count: selectedExecution.coalesced_count ?? 1 })}</Badge>
                )}
                {selectedExecution.window_start_at ? (
                  <span>{t('cron.scheduledAt', { time: new Date(selectedExecution.window_start_at).toLocaleString() })}</span>
                ) : null}
                {(selectedExecution.status === 'pending' || selectedExecution.status === 'running') && (
                  <Button type="button" variant="outline" size="sm" className="ml-auto" onClick={() => { void cancelExecution(selectedExecution.id); }}>
                    {t('cron.cancelExecution')}
                  </Button>
                )}
              </div>
              {/* Output Section Only */}
              <h4 className="text-xs font-medium text-muted-foreground mb-2">{t('cron.executionOutput')}</h4>
              {selectedOutput ? (
                <div className="rounded-lg bg-card border p-3">
                  <MarkdownContent variant="simple" className="text-xs leading-relaxed">
                    {selectedOutput}
                  </MarkdownContent>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No output</p>
              )}

              {/* Error Section */}
              {selectedExecution.error && (
                <div className="mt-4">
                  <h4 className="text-xs font-medium text-destructive mb-2">Error</h4>
                  <div className="rounded-lg bg-destructive/5 border border-destructive/20 p-3">
                    <p className="text-xs text-destructive whitespace-pre-wrap">
                      {getExecutionErrorDisplay(selectedExecution.error, t)}
                    </p>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center h-full text-muted-foreground">
              <Clock size={40} className="mb-2 opacity-50" />
              <p className="text-sm">{t('cron.selectExecution')}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
