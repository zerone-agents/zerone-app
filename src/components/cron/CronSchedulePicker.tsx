'use client';

import { useMemo } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { cronToHuman } from '@/lib/cron-human';
import type { TranslateFn } from '@/lib/cron-human';
import { useTranslation } from '@/hooks/useTranslation';

type ScheduleMode = 'interval' | 'daily' | 'weekly';

interface CronSchedulePickerProps {
  value: string;
  onChange: (cron: string) => void;
}

const WEEK_DAY_KEYS = [
  'cron.day.1',
  'cron.day.2',
  'cron.day.3',
  'cron.day.4',
  'cron.day.5',
  'cron.day.6',
  'cron.day.0',
] as const;

function buildIntervalCron(count: number, unit: 'minute' | 'hour'): string {
  if (unit === 'minute') return `*/${count} * * * *`;
  return `0 */${count} * * *`;
}

function buildDailyCron(hour: number, minute: number): string {
  return `${minute} ${hour} * * *`;
}

function buildWeeklyCron(hour: number, minute: number, days: number[]): string {
  const sorted = [...days].sort((a, b) => a - b);
  const dayField = sorted.join(',');
  return `${minute} ${hour} * * ${dayField}`;
}

function parseCronToState(cron: string): {
  mode: ScheduleMode;
  intervalCount: number;
  intervalUnit: 'minute' | 'hour';
  hour: number;
  minute: number;
  selectedDays: number[];
} {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) {
    return { mode: 'interval', intervalCount: 5, intervalUnit: 'minute', hour: 9, minute: 0, selectedDays: [1, 2, 3, 4, 5] };
  }

  const [m, h, dom, mon, dow] = parts;

  if (dom === '*' && mon === '*' && dow === '*') {
    const intervalMinMatch = m.match(/^\*\/(\d+)$/);
    if (intervalMinMatch) {
      return { mode: 'interval', intervalCount: parseInt(intervalMinMatch[1]!, 10), intervalUnit: 'minute', hour: 9, minute: 0, selectedDays: [1, 2, 3, 4, 5] };
    }
    const intervalHourMatch = h.match(/^\*\/(\d+)$/);
    if (intervalHourMatch && /^\d+$/.test(m)) {
      return { mode: 'interval', intervalCount: parseInt(intervalHourMatch[1]!, 10), intervalUnit: 'hour', hour: 9, minute: parseInt(m, 10), selectedDays: [1, 2, 3, 4, 5] };
    }
    if (/^\d+$/.test(m) && /^\d+$/.test(h)) {
      return { mode: 'daily', intervalCount: 5, intervalUnit: 'minute', hour: parseInt(h, 10), minute: parseInt(m, 10), selectedDays: [1, 2, 3, 4, 5] };
    }
    return { mode: 'interval', intervalCount: 5, intervalUnit: 'minute', hour: 9, minute: 0, selectedDays: [1, 2, 3, 4, 5] };
  }

  if (/^\d+$/.test(m) && /^\d+$/.test(h) && dom === '*' && mon === '*' && dow !== '*') {
    const days = dow.split(',').map(Number).filter(d => d >= 0 && d <= 6);
    if (dow === '1-5') {
      return { mode: 'weekly', intervalCount: 5, intervalUnit: 'minute', hour: parseInt(h, 10), minute: parseInt(m, 10), selectedDays: [1, 2, 3, 4, 5] };
    }
    if (days.length > 0) {
      return { mode: 'weekly', intervalCount: 5, intervalUnit: 'minute', hour: parseInt(h, 10), minute: parseInt(m, 10), selectedDays: days };
    }
  }

  return { mode: 'interval', intervalCount: 5, intervalUnit: 'minute', hour: 9, minute: 0, selectedDays: [1, 2, 3, 4, 5] };
}

export function CronSchedulePicker({ value, onChange }: CronSchedulePickerProps) {
  const { t } = useTranslation();
  const tr = t as TranslateFn;

  const state = useMemo(() => parseCronToState(value), [value]);

  const mode = state.mode;
  const isInterval = mode === 'interval';
  const isDaily = mode === 'daily';
  const isWeekly = mode === 'weekly';

  const preview = useMemo(() => {
    try {
      return cronToHuman(value, tr);
    } catch {
      return value;
    }
  }, [value, tr]);

  const handleModeChange = (newMode: ScheduleMode) => {
    switch (newMode) {
      case 'interval':
        onChange(buildIntervalCron(state.intervalCount, state.intervalUnit));
        break;
      case 'daily':
        onChange(buildDailyCron(state.hour, state.minute));
        break;
      case 'weekly':
        onChange(buildWeeklyCron(state.hour, state.minute, state.selectedDays));
        break;
    }
  };

  const toggleDay = (day: number) => {
    const days = state.selectedDays.includes(day)
      ? state.selectedDays.filter(d => d !== day)
      : [...state.selectedDays, day];
    if (days.length === 0) return;
    onChange(buildWeeklyCron(state.hour, state.minute, days));
  };

  const setAllDays = () => onChange(buildWeeklyCron(state.hour, state.minute, [0, 1, 2, 3, 4, 5, 6]));
  const setWeekdays = () => onChange(buildWeeklyCron(state.hour, state.minute, [1, 2, 3, 4, 5]));

  return (
    <div className="flex flex-col gap-3">
      <Label className="text-xs font-medium text-muted-foreground">
        {t('cron.scheduleType')}
      </Label>

      <div className="flex gap-1">
        {(['interval', 'daily', 'weekly'] as ScheduleMode[]).map((m) => (
          <Button
            key={m}
            variant={mode === m ? 'default' : 'outline'}
            size="xs"
            onClick={() => handleModeChange(m)}
          >
            {m === 'interval' ? t('cron.scheduleInterval') : m === 'daily' ? t('cron.scheduleDaysAll') : t('cron.scheduleDaysCustom')}
          </Button>
        ))}
      </div>

      {isInterval && (
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">每</span>
          <Input
            type="number"
            min={1}
            max={59}
            value={state.intervalCount}
            onChange={(e) => {
              const v = Math.max(1, Math.min(59, parseInt(e.target.value) || 1));
              onChange(buildIntervalCron(v, state.intervalUnit));
            }}
            className="w-16 h-8 text-center text-sm"
          />
          <div className="flex gap-1">
            <Button
              variant={state.intervalUnit === 'minute' ? 'default' : 'outline'}
              size="xs"
              onClick={() => onChange(buildIntervalCron(state.intervalCount, 'minute'))}
            >
              {t('cron.scheduleIntervalMinute')}
            </Button>
            <Button
              variant={state.intervalUnit === 'hour' ? 'default' : 'outline'}
              size="xs"
              onClick={() => onChange(buildIntervalCron(state.intervalCount, 'hour'))}
            >
              {t('cron.scheduleIntervalHour')}
            </Button>
          </div>
        </div>
      )}

      {(isDaily || isWeekly) && (
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">{t('cron.scheduleTime')}</span>
          <Input
            type="time"
            value={`${String(state.hour).padStart(2, '0')}:${String(state.minute).padStart(2, '0')}`}
            onChange={(e) => {
              const [h, m] = e.target.value.split(':').map(Number);
              if (isDaily) onChange(buildDailyCron(h!, m!));
              else onChange(buildWeeklyCron(h!, m!, state.selectedDays));
            }}
            className="w-28 h-8 text-sm"
          />
        </div>
      )}

      {isWeekly && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">{t('cron.scheduleDays')}</span>
            <Button variant="outline" size="xs" onClick={setAllDays}>
              {t('cron.scheduleDaysAll')}
            </Button>
            <Button variant="outline" size="xs" onClick={setWeekdays}>
              {t('cron.scheduleDaysWeekdays')}
            </Button>
          </div>
          <div className="flex gap-1">
            {WEEK_DAY_KEYS.map((dayKey, i) => {
              const dayNum = i < 6 ? i + 1 : 0;
              const selected = state.selectedDays.includes(dayNum);
              return (
                <Button
                  key={dayKey}
                  variant={selected ? 'default' : 'outline'}
                  size="xs"
                  className={cn('w-9 h-8 p-0 text-xs')}
                  onClick={() => toggleDay(dayNum)}
                >
                  {t(dayKey as Parameters<typeof t>[0]).slice(1)}
                </Button>
              );
            })}
          </div>
        </div>
      )}

      <div className="rounded-md bg-muted/50 px-3 py-2">
        <p className="text-[11px] text-muted-foreground mb-0.5">{t('cron.schedulePreview')}</p>
        <p className="text-xs font-medium">{preview}</p>
      </div>
    </div>
  );
}
