'use client';

import { useState, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { cronToHuman } from '@/lib/cron-human';
import { useTranslation } from '@/hooks/useTranslation';
import { CronExpressionHelper } from './CronExpressionHelper';
import { agents, getAgentById } from '@/lib/agent-catalog';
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

  const [frequency, setFrequency] = useState<'recurring' | 'oneshot'>('recurring');
  const [cronExpression, setCronExpression] = useState('*/5 * * * *');
  const [prompt, setPrompt] = useState('');
  const [agentId, setAgentId] = useState<string | undefined>(undefined);
  const [submitting, setSubmitting] = useState(false);

  const [errors, setErrors] = useState<{ cron?: boolean; prompt?: boolean }>({});

  const validate = useCallback(() => {
    const next: typeof errors = {};
    if (frequency === 'recurring' && !isValidCron(cronExpression)) {
      next.cron = true;
    }
    if (!prompt.trim()) {
      next.prompt = true;
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }, [frequency, cronExpression, prompt]);

  const handleSubmit = async () => {
    if (!validate()) return;

    setSubmitting(true);
    try {
      const params: CreateCronTaskParams = {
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
    <div className="flex flex-col gap-4">
      {/* Frequency toggle */}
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

      {/* Cron expression (only for recurring) */}
      {frequency === 'recurring' && (
        <CronExpressionHelper
          value={cronExpression}
          onChange={(val) => {
            setCronExpression(val);
            if (errors.cron) setErrors((prev) => ({ ...prev, cron: false }));
          }}
        />
      )}
      {errors.cron && (
        <p className="text-xs text-red-500">
          {t('cron.invalidCron')}
        </p>
      )}

      {/* Prompt */}
      <div className="flex flex-col gap-1.5">
        <Label className="text-xs font-medium text-muted-foreground">
          {t('cron.prompt')}
        </Label>
        <Textarea
          value={prompt}
          onChange={(e) => {
            setPrompt(e.target.value);
            if (errors.prompt) setErrors((prev) => ({ ...prev, prompt: false }));
          }}
          placeholder={t('cron.prompt')}
          className={cn(
            'min-h-[80px] resize-none text-sm',
            errors.prompt && 'border-red-500/50 focus-visible:border-red-500',
          )}
        />
        {errors.prompt && (
          <p className="text-xs text-red-500">
            {t('cron.promptRequired')}
          </p>
        )}
      </div>

      {/* Agent selector */}
      <div className="flex flex-col gap-1.5">
        <Label className="text-xs font-medium text-muted-foreground">
          {t('cron.selectAgent')}
        </Label>
        <div className="flex flex-wrap gap-1">
          <Button
            variant={agentId === undefined ? 'default' : 'outline'}
            size="xs"
            onClick={() => setAgentId(undefined)}
          >
            {t('cron.defaultAgent')}
          </Button>
          {agents.map((agent) => (
            <Button
              key={agent.id}
              variant={agentId === agent.id ? 'default' : 'outline'}
              size="xs"
              onClick={() => setAgentId(agent.id)}
              style={{
                backgroundColor: agentId === agent.id ? agent.iconBg : undefined,
                borderColor: agentId === agent.id ? agent.iconColor : undefined,
                color: agentId === agent.id ? agent.iconColor : undefined,
              }}
            >
              {t(agent.titleKey)}
            </Button>
          ))}
        </div>
      </div>

      {/* Actions */}
      <div className="flex justify-end gap-2 pt-2">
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
