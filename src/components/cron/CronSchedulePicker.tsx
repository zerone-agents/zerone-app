'use client';

import { useMemo } from 'react';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';

type ScheduleMode = 'oneshot' | 'recurring' | 'interval';

interface CronSchedulePickerProps {
  value: string;
  onChange: (cron: string) => void;
}

const WEEK_DAY_KEYS = [
  'cron.dayShort.1',
  'cron.dayShort.2',
  'cron.dayShort.3',
  'cron.dayShort.4',
  'cron.dayShort.5',
  'cron.dayShort.6',
  'cron.dayShort.0',
] as const;

function buildOneshotCron(dateTime: string): string {
  return `@once:${dateTime}`;
}

function buildIntervalCron(count: number, unit: 'minute' | 'hour'): string {
  if (unit === 'minute') return `*/${count} * * * *`;
  return `0 */${count} * * *`;
}

function buildRecurringCron(hour: number, minute: number, days: number[]): string {
  const sorted = [...days].sort((a, b) => a - b);
  const dayField = sorted.join(',');
  return `${minute} ${hour} * * ${dayField}`;
}

function parseCronToState(cron: string): {
  mode: ScheduleMode;
  oneshotDateTime: string;
  intervalCount: number;
  intervalUnit: 'minute' | 'hour';
  hour: number;
  minute: number;
  selectedDays: number[];
} {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const defaultDateTime = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;

  if (cron.startsWith('@once:')) {
    return {
      mode: 'oneshot',
      oneshotDateTime: cron.slice(6),
      intervalCount: 5,
      intervalUnit: 'minute',
      hour: 9,
      minute: 0,
      selectedDays: [1, 2, 3, 4, 5],
    };
  }

  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) {
    return {
      mode: 'oneshot',
      oneshotDateTime: defaultDateTime,
      intervalCount: 5,
      intervalUnit: 'minute',
      hour: 9,
      minute: 0,
      selectedDays: [1, 2, 3, 4, 5],
    };
  }

  const [m, h, dom, mon, dow] = parts;

  if (dom === '*' && mon === '*' && dow === '*') {
    const intervalMinMatch = m.match(/^\*\/(\d+)$/);
    if (intervalMinMatch) {
      return {
        mode: 'interval',
        oneshotDateTime: defaultDateTime,
        intervalCount: parseInt(intervalMinMatch[1]!, 10),
        intervalUnit: 'minute',
        hour: 9,
        minute: 0,
        selectedDays: [1, 2, 3, 4, 5],
      };
    }
    const intervalHourMatch = h.match(/^\*\/(\d+)$/);
    if (intervalHourMatch && /^\d+$/.test(m)) {
      return {
        mode: 'interval',
        oneshotDateTime: defaultDateTime,
        intervalCount: parseInt(intervalHourMatch[1]!, 10),
        intervalUnit: 'hour',
        hour: 9,
        minute: parseInt(m, 10),
        selectedDays: [1, 2, 3, 4, 5],
      };
    }
  }

  if (/^\d+$/.test(m) && /^\d+$/.test(h) && dom === '*' && mon === '*' && dow !== '*') {
    const days = dow.split(',').map(Number).filter(d => d >= 0 && d <= 6);
    if (dow === '1-5') {
      return {
        mode: 'recurring',
        oneshotDateTime: defaultDateTime,
        intervalCount: 5,
        intervalUnit: 'minute',
        hour: parseInt(h, 10),
        minute: parseInt(m, 10),
        selectedDays: [1, 2, 3, 4, 5],
      };
    }
    if (days.length > 0) {
      return {
        mode: 'recurring',
        oneshotDateTime: defaultDateTime,
        intervalCount: 5,
        intervalUnit: 'minute',
        hour: parseInt(h, 10),
        minute: parseInt(m, 10),
        selectedDays: days,
      };
    }
  }

  return {
    mode: 'oneshot',
    oneshotDateTime: defaultDateTime,
    intervalCount: 5,
    intervalUnit: 'minute',
    hour: 9,
    minute: 0,
    selectedDays: [1, 2, 3, 4, 5],
  };
}

export function CronSchedulePicker({ value, onChange }: CronSchedulePickerProps) {
  const { t } = useTranslation();

  const state = useMemo(() => parseCronToState(value), [value]);
  const mode = state.mode;

  const handleModeChange = (newMode: ScheduleMode) => {
    switch (newMode) {
      case 'oneshot':
        onChange(buildOneshotCron(state.oneshotDateTime));
        break;
      case 'interval':
        onChange(buildIntervalCron(state.intervalCount, state.intervalUnit));
        break;
      case 'recurring':
        onChange(buildRecurringCron(state.hour, state.minute, state.selectedDays));
        break;
    }
  };

  const toggleDay = (day: number) => {
    const days = state.selectedDays.includes(day)
      ? state.selectedDays.filter(d => d !== day)
      : [...state.selectedDays, day];
    if (days.length === 0) return;
    onChange(buildRecurringCron(state.hour, state.minute, days));
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">{t('cron.scheduleType')}</span>
        <div className="inline-flex h-7 items-center rounded-md bg-muted p-0.5">
          {(['oneshot', 'recurring', 'interval'] as ScheduleMode[]).map((m) => (
            <button
              type="button"
              key={m}
              onClick={() => handleModeChange(m)}
              className={cn(
                'inline-flex items-center justify-center rounded-sm px-2.5 py-1 text-xs font-medium transition-all',
                mode === m
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {m === 'oneshot'
                ? t('cron.schedule.oneshot')
                : m === 'recurring'
                  ? t('cron.schedule.recurring')
                  : t('cron.schedule.interval')}
            </button>
          ))}
        </div>
      </div>

      {mode === 'oneshot' && (
        <Input
          type="datetime-local"
          value={state.oneshotDateTime}
          onChange={(e) => onChange(buildOneshotCron(e.target.value))}
          className="h-8 text-sm"
        />
      )}

      {mode === 'interval' && (
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">{t('cron.every')}</span>
          <Input
            type="number"
            min={1}
            max={59}
            value={state.intervalCount}
            onChange={(e) => {
              const v = Math.max(1, Math.min(59, parseInt(e.target.value) || 1));
              onChange(buildIntervalCron(v, state.intervalUnit));
            }}
            className="w-[4.5rem] h-8 text-center text-sm"
          />
          <Select
            value={state.intervalUnit}
            onValueChange={(v: 'minute' | 'hour') =>
              onChange(buildIntervalCron(state.intervalCount, v))
            }
          >
            <SelectTrigger className="w-20 h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="minute">{t('cron.minute')}</SelectItem>
              <SelectItem value="hour">{t('cron.hour')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}

      {mode === 'recurring' && (
        <div className="flex flex-col gap-3">
          <Input
            type="time"
            value={`${String(state.hour).padStart(2, '0')}:${String(state.minute).padStart(2, '0')}`}
            onChange={(e) => {
              const value = e.target.value;
              if (!value) return;
              const parts = value.split(':');
              if (parts.length !== 2) return;
              const h = parseInt(parts[0], 10);
              const m = parseInt(parts[1], 10);
              if (isNaN(h) || isNaN(m) || h < 0 || h > 23 || m < 0 || m > 59) return;
              onChange(buildRecurringCron(h, m, state.selectedDays));
            }}
            className="h-8 text-sm"
          />

          <div className="flex gap-1.5">
            {WEEK_DAY_KEYS.map((dayKey, i) => {
              const dayNum = i < 6 ? i + 1 : 0;
              const selected = state.selectedDays.includes(dayNum);
              return (
                <button
                  type="button"
                  key={dayKey}
                  onClick={() => toggleDay(dayNum)}
                  className={cn(
                    'w-9 h-9 rounded-full text-xs font-medium transition-colors',
                    selected
                      ? 'bg-foreground text-background'
                      : 'bg-muted text-muted-foreground hover:text-foreground'
                  )}
                >
                  {t(dayKey as Parameters<typeof t>[0])}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
