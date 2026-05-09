'use client';

import { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { ArrowLeft, SpinnerGap, Clock, PencilSimple, Calendar as CalendarIcon, CaretLeft, CaretRight } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useCronExecutions } from '@/hooks/useCronExecutions';
import { useTranslation } from '@/hooks/useTranslation';
import { cronClient } from '@/lib/cron-client';
import { showToast } from '@/hooks/useToast';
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

function getStatusColor(status: CronExecution['status']) {
  switch (status) {
    case 'succeeded':
    case 'completed':
      return 'bg-emerald-500';
    case 'running':
    case 'pending':
      return 'bg-blue-500';
    case 'failed':
    case 'timeout':
    case 'cancelled':
      return 'bg-red-500';
    case 'orphaned':
      return 'bg-amber-500';
    default:
      return 'bg-gray-500';
  }
}

function getStatusBadgeStyle(status: CronExecution['status']) {
  switch (status) {
    case 'running':
    case 'pending':
      return 'bg-blue-50 text-blue-700 border-blue-200';
    case 'succeeded':
    case 'completed':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'failed':
    case 'timeout':
    case 'cancelled':
      return 'bg-red-50 text-red-700 border-red-200';
    case 'orphaned':
      return 'bg-amber-50 text-amber-700 border-amber-200';
    default:
      return 'bg-gray-50 text-gray-700 border-gray-200';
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

  return (
    <Badge variant="outline" className={cn('text-xs px-2 py-0.5', getStatusBadgeStyle(status))}>
      {label}
    </Badge>
  );
}

export function CronTaskHistory({ task, onBack }: CronTaskHistoryProps) {
  const { t } = useTranslation();
  const { executions, loading, hasMore, loadMore } = useCronExecutions(task.id);
  const [manuallySelected, setManuallySelected] = useState<CronExecution | null>(null);
  const [taskName, setTaskName] = useState(task.name || '');
  const [isEditingName, setIsEditingName] = useState(false);
  const [editName, setEditName] = useState('');
  const dateRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const nameInputRef = useRef<HTMLInputElement>(null);

  const selectedExecution = manuallySelected ?? (executions.length > 0 ? executions[0] : null);

  // Focus input when editing starts
  useEffect(() => {
    if (isEditingName && nameInputRef.current) {
      nameInputRef.current.focus();
      nameInputRef.current.select();
    }
  }, [isEditingName]);

  // Group executions by date (descending - newest first)
  const groupedExecutions = useMemo(() => {
    const groups: Record<string, CronExecution[]> = {};
    const sorted = [...executions].sort((a, b) => {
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
  }, [executions]);

  const dates = useMemo(() => Object.keys(groupedExecutions), [groupedExecutions]);

  const handleDateSelect = (date: string) => {
    const element = dateRefs.current[date];
    if (element) {
      element.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleStartEditName = useCallback(() => {
    setEditName(taskName || '');
    setIsEditingName(true);
  }, [taskName]);

  const handleSaveName = useCallback(async () => {
    const trimmed = editName.trim();
    if (!trimmed) {
      setIsEditingName(false);
      return;
    }
    try {
      await cronClient.update(task.id, { name: trimmed });
      setTaskName(trimmed);
      showToast({ type: 'success', message: t('cron.nameUpdated') });
    } catch {
      showToast({ type: 'error', message: t('cron.nameUpdateFailed') });
    }
    setIsEditingName(false);
  }, [editName, task.id, t]);

  const handleNameKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      handleSaveName();
    } else if (e.key === 'Escape') {
      setIsEditingName(false);
    }
  }, [handleSaveName]);

  const selectedOutput = selectedExecution ? extractTextOutput(selectedExecution.output || '') : '';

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

        {/* Editable Task Name */}
        <div className="flex items-center gap-1.5 min-w-0">
          {isEditingName ? (
            <Input
              ref={nameInputRef}
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              onKeyDown={handleNameKeyDown}
              onBlur={handleSaveName}
              className="h-7 text-sm max-w-[200px]"
            />
          ) : (
            <>
              <p className="text-sm font-medium truncate max-w-[200px]">{taskName || task.prompt}</p>
              <Button
                variant="ghost"
                size="icon"
                onClick={handleStartEditName}
                className="shrink-0 h-6 w-6"
              >
                <PencilSimple size={12} className="text-muted-foreground" />
              </Button>
            </>
          )}
        </div>

        <DatePicker
          dates={dates}
          selectedDate={null}
          onSelect={handleDateSelect}
          placeholder={t('cron.allDates')}
        />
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
              {dates.map(date => (
                <div key={date} ref={el => { dateRefs.current[date] = el; }}>
                  {/* Date Header */}
                  <h3 className="text-base font-medium text-foreground mb-3">{date}</h3>

                  {/* Timeline Items */}
                  <div className="relative pl-4">
                    <div className="absolute left-[7px] top-3 bottom-0 w-px bg-border" />

                    {groupedExecutions[date].map((exec, index) => (
                      <div
                        key={exec.id}
                        onClick={() => setManuallySelected(exec)}
                        className={cn(
                          'relative pb-4 cursor-pointer group',
                          index === groupedExecutions[date].length - 1 && 'pb-0'
                        )}
                      >
                        <div className="absolute left-[-13px] top-3 z-10">
                          <div className={cn(
                            'w-2 h-2 rounded-full ring-4 ring-background',
                            getStatusColor(exec.status)
                          )} />
                        </div>

                        <div
                          className={cn(
                            'rounded-lg border p-3 transition-all',
                            selectedExecution?.id === exec.id
                              ? 'border-primary bg-primary/5 shadow-sm'
                              : 'border-border/50 bg-card hover:border-border hover:bg-muted/30'
                          )}
                        >
                          {/* Date + Time + Status */}
                          <div className="flex items-center gap-2 mb-2">
                            <span className="text-xs text-muted-foreground">
                              {formatDateTime(exec.started_at)}
                            </span>
                            <StatusBadge status={exec.status} />
                          </div>

                          {/* Output Preview */}
                          {exec.output && (
                            <p className="text-xs text-muted-foreground line-clamp-3">
                              {extractTextOutput(exec.output)}
                            </p>
                          )}
                          {exec.error && (
                            <p className="text-xs text-destructive line-clamp-2">
                              {exec.error}
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
              {hasMore && (
                <div className="flex justify-center pt-4">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-xs text-muted-foreground"
                    onClick={loadMore}
                    disabled={loading}
                  >
                    {loading ? <SpinnerGap size={14} className="animate-spin mr-1" /> : null}
                    {t('cron.loadMore')}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right: Detail Panel (40%) */}
        <div className="w-[40%] overflow-y-auto bg-muted/20">
          {selectedExecution ? (
            <div className="p-4">
              {/* Output Section Only */}
              <h4 className="text-xs font-medium text-muted-foreground mb-2">{t('cron.executionOutput')}</h4>
              {selectedOutput ? (
                <div className="rounded-lg bg-card border p-3">
                  <pre className="text-xs leading-relaxed whitespace-pre-wrap break-all">
                    {selectedOutput}
                  </pre>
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
                      {selectedExecution.error}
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

// Date Picker Component
interface DatePickerProps {
  dates: string[];
  selectedDate: string | null;
  onSelect: (date: string) => void;
  placeholder: string;
}

function DatePicker({ dates, selectedDate, onSelect, placeholder }: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const [currentMonth, setCurrentMonth] = useState(() => {
    if (dates.length > 0) {
      const latest = dates[0];
      const [year, month] = latest.split('/').map(Number);
      return new Date(year, month - 1, 1);
    }
    return new Date();
  });

  const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 
    'July', 'August', 'September', 'October', 'November', 'December'];

  const availableDates = useMemo(() => {
    return new Set(dates);
  }, [dates]);

  const year = currentMonth.getFullYear();
  const month = currentMonth.getMonth();
  const firstDayOfMonth = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const prevMonth = () => {
    setCurrentMonth(new Date(year, month - 1, 1));
  };

  const nextMonth = () => {
    setCurrentMonth(new Date(year, month + 1, 1));
  };

  const handleSelect = (day: number) => {
    const dateStr = `${year}/${String(month + 1).padStart(2, '0')}/${String(day).padStart(2, '0')}`;
    if (availableDates.has(dateStr)) {
      onSelect(dateStr);
      setOpen(false);
    }
  };

  const displayValue = selectedDate || placeholder;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          className="w-44 h-8 text-xs justify-between font-normal"
        >
          <span className="truncate">{displayValue}</span>
          <CalendarIcon size={14} className="text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-3" align="end">
        {/* Calendar Header */}
        <div className="flex items-center justify-between mb-3">
          <Button variant="ghost" size="icon" onClick={prevMonth} className="h-7 w-7">
            <CaretLeft size={16} />
          </Button>
          <span className="text-sm font-medium">
            {monthNames[month]} {year}
          </span>
          <Button variant="ghost" size="icon" onClick={nextMonth} className="h-7 w-7">
            <CaretRight size={16} />
          </Button>
        </div>

        {/* Weekday Headers */}
        <div className="grid grid-cols-7 gap-0 mb-2">
          {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map(day => (
            <div key={day} className="text-center text-[10px] text-muted-foreground py-1">
              {day}
            </div>
          ))}
        </div>

        {/* Calendar Days */}
        <div className="grid grid-cols-7 gap-1">
          {/* Empty cells for days before the 1st */}
          {Array.from({ length: firstDayOfMonth }).map((_, i) => (
            <div key={`empty-${i}`} className="h-7" />
          ))}
          
          {/* Days of the month */}
          {Array.from({ length: daysInMonth }).map((_, i) => {
            const day = i + 1;
            const dateStr = `${year}/${String(month + 1).padStart(2, '0')}/${String(day).padStart(2, '0')}`;
            const isAvailable = availableDates.has(dateStr);
            const isSelected = dateStr === selectedDate;

            return (
              <button
                key={day}
                onClick={() => isAvailable && handleSelect(day)}
                disabled={!isAvailable}
                className={cn(
                  'h-7 w-7 text-xs rounded-md flex items-center justify-center transition-colors',
                  isSelected
                    ? 'bg-primary text-primary-foreground'
                    : isAvailable
                    ? 'hover:bg-muted cursor-pointer'
                    : 'text-muted-foreground/30 cursor-not-allowed'
                )}
              >
                {day}
              </button>
            );
          })}
        </div>

        {/* Footer */}
        <div className="flex justify-between items-center mt-3 pt-2 border-t">
          <span className="text-[10px] text-muted-foreground">
            {dates.length} dates
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 text-xs"
            onClick={() => {
              if (dates.length > 0) {
                onSelect(dates[0]);
                setOpen(false);
              }
            }}
          >
            Latest
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
