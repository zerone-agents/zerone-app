'use client';

import { useState, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { cronToHuman } from '@/lib/cron-human';
import { useTranslation } from '@/hooks/useTranslation';
import { CronSchedulePicker } from './CronSchedulePicker';
import { agents } from '@/lib/agent-catalog';
import type { CreateCronTaskParams } from '@/types';

interface CronTaskCreateProps {
  onSubmit: (params: CreateCronTaskParams) => Promise<void>;
  onCancel: () => void;
}

function isValidCron(cron: string): boolean {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  return cronToHuman(cron) !== cron;
}

export function CronTaskCreate({ onSubmit, onCancel }: CronTaskCreateProps) {
  const { t } = useTranslation();

  const [name, setName] = useState('');
  const [frequency, setFrequency] = useState<'recurring' | 'oneshot'>('recurring');
  const [cronExpression, setCronExpression] = useState('*/5 * * * *');
  const [prompt, setPrompt] = useState('');
  const [agentId, setAgentId] = useState<string | undefined>(undefined);
  const [submitting, setSubmitting] = useState(false);

  const [errors, setErrors] = useState<{ cron?: boolean; prompt?: boolean; name?: boolean }>({});

  const validate = useCallback(() => {
    const next: typeof errors = {};
    if (!name.trim()) {
      next.name = true;
    }
    if (frequency === 'recurring' && !isValidCron(cronExpression)) {
      next.cron = true;
    }
    if (!prompt.trim()) {
      next.prompt = true;
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }, [frequency, cronExpression, prompt, name]);

  const handleSubmit = async () => {
    if (!validate()) return;

    setSubmitting(true);
    try {
      const params: CreateCronTaskParams = {
        name: name.trim(),
        cron: frequency === 'recurring' ? cronExpression : '@once',
        prompt: prompt.trim(),
        recurring: frequency === 'recurring',
        agentId,
      };
      await onSubmit(params);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col gap-5 max-w-lg">
      <div className="flex flex-col gap-1.5">
        <Label className="text-xs font-medium text-muted-foreground">
          {t('cron.taskName')}
        </Label>
        <Input
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (errors.name) setErrors((prev) => ({ ...prev, name: false }));
          }}
          placeholder={t('cron.taskNamePlaceholder')}
          className={cn(
            'h-8 text-sm',
            errors.name && 'border-destructive/50 focus-visible:border-destructive',
          )}
        />
        {errors.name && (
          <p className="text-xs text-destructive">
            {t('cron.taskNameRequired')}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <Label className="text-xs font-medium text-muted-foreground">
          {t('cron.frequency')}
        </Label>
        <div className="flex gap-1">
          <Button
            variant={frequency === 'recurring' ? 'default' : 'outline'}
            size="xs"
            onClick={() => setFrequency('recurring')}
          >
            {t('cron.recurring')}
          </Button>
          <Button
            variant={frequency === 'oneshot' ? 'default' : 'outline'}
            size="xs"
            onClick={() => setFrequency('oneshot')}
          >
            {t('cron.oneShot')}
          </Button>
        </div>
      </div>

      {frequency === 'recurring' && (
        <CronSchedulePicker
          value={cronExpression}
          onChange={(val) => {
            setCronExpression(val);
            if (errors.cron) setErrors((prev) => ({ ...prev, cron: false }));
          }}
        />
      )}
      {errors.cron && (
        <p className="text-xs text-destructive">
          {t('cron.invalidCron')}
        </p>
      )}

      <div className="flex flex-col gap-1.5">
        <Label className="text-xs font-medium text-muted-foreground">
          {t('cron.selectAgent')}
        </Label>
        <Select
          value={agentId ?? '__default__'}
          onValueChange={(v) => setAgentId(v === '__default__' ? undefined : v)}
        >
          <SelectTrigger className="h-8 text-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__default__">{t('cron.defaultAgent')}</SelectItem>
            {agents.map((agent) => (
              <SelectItem key={agent.id} value={agent.id}>
                {t(agent.titleKey)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-[11px] text-muted-foreground">
          {t('cron.agentHint')}
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label className="text-xs font-medium text-muted-foreground">
          {t('cron.taskPrompt')}
        </Label>
        <Textarea
          value={prompt}
          onChange={(e) => {
            setPrompt(e.target.value);
            if (errors.prompt) setErrors((prev) => ({ ...prev, prompt: false }));
          }}
          placeholder={t('cron.taskPromptPlaceholder')}
          className={cn(
            'min-h-[100px] resize-none text-sm',
            errors.prompt && 'border-destructive/50 focus-visible:border-destructive',
          )}
        />
        {errors.prompt && (
          <p className="text-xs text-destructive">
            {t('cron.promptRequired')}
          </p>
        )}
      </div>

      <div className="flex justify-end gap-2 pt-1">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t('cron.cancel')}
        </Button>
        <Button size="sm" onClick={handleSubmit} disabled={submitting}>
          {submitting ? t('common.loading') : t('cron.createTask')}
        </Button>
      </div>
    </div>
  );
}
