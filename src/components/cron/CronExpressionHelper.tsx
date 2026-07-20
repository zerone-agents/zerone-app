'use client';

import { useMemo } from 'react';
import { Check, X } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { cronToHuman } from '@/lib/cron-human';
import type { TranslateFn } from '@/lib/cron-human';
import { useTranslation } from '@/hooks/useTranslation';

interface CronExpressionHelperProps {
  value: string;
  onChange: (cron: string) => void;
}

const PRESETS: { key: string; cron: string }[] = [
  { key: 'cron.every5min', cron: '*/5 * * * *' },
  { key: 'cron.everyHour', cron: '7 * * * *' },
  { key: 'cron.everyDay', cron: '3 9 * * *' },
  { key: 'cron.everyWeek', cron: '3 9 * * 1' },
  { key: 'cron.weekdays', cron: '3 9 * * 1-5' },
];

function isValidCron(cron: string): boolean {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const human = cronToHuman(cron);
  return human !== cron;
}

export function CronExpressionHelper({ value, onChange }: CronExpressionHelperProps) {
  const { t } = useTranslation();
  const tr = t as TranslateFn;

  const valid = useMemo(() => {
    if (!value.trim()) return null;
    return isValidCron(value);
  }, [value]);

  const humanDescription = useMemo(() => {
    if (!value.trim()) return '';
    return cronToHuman(value, tr);
  }, [value, tr]);

  return (
    <div className="flex flex-col gap-2">
      <Label className="text-xs font-medium text-muted-foreground">
        {t('cron.cronExpression')}
      </Label>
      <div className="relative">
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="*/5 * * * *"
          className={cn(
            'pr-8 font-mono text-sm',
            valid === true && 'border-status-success/50 focus-visible:border-status-success',
            valid === false && 'border-destructive/50 focus-visible:border-destructive',
          )}
        />
        {valid !== null && (
          <span
            className={cn(
              'absolute right-2 top-1/2 -translate-y-1/2 text-xs',
              valid ? 'text-status-success-foreground' : 'text-destructive',
            )}
          >
            {valid ? <Check size={14} /> : <X size={14} />}
          </span>
        )}
      </div>

      {humanDescription && humanDescription !== value && (
        <p className="text-xs text-muted-foreground">
          {humanDescription}
        </p>
      )}
      {valid === false && (
        <p className="text-xs text-destructive">
          {t('cron.invalidCron')}
        </p>
      )}

      <div className="flex flex-wrap gap-1.5">
        {PRESETS.map((preset) => (
          <Button
            key={preset.cron}
            variant="outline"
            size="xs"
            className={cn(
              'font-mono text-[11px]',
              value === preset.cron && 'bg-primary/10 border-primary/30 text-primary',
            )}
            onClick={() => onChange(preset.cron)}
          >
            {t(preset.key as Parameters<typeof t>[0])}
          </Button>
        ))}
      </div>
    </div>
  );
}
