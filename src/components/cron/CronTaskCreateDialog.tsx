'use client';

import { useState, useCallback, useEffect } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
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
import { useTranslation } from '@/hooks/useTranslation';
import { CronSchedulePicker } from './CronSchedulePicker';
import { agents } from '@/lib/agent-catalog';
import type { CreateCronTaskParams } from '@/types';

interface CronTaskCreateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (params: CreateCronTaskParams) => Promise<void>;
}

function isOneshot(cron: string): boolean {
  return cron.startsWith('@once');
}

export function CronTaskCreateDialog({
  open,
  onOpenChange,
  onSubmit,
}: CronTaskCreateDialogProps) {
  const { t } = useTranslation();

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const defaultDateTime = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;

  const [name, setName] = useState('');
  const [scheduleValue, setScheduleValue] = useState('@once:' + defaultDateTime);
  const [prompt, setPrompt] = useState('');
  const [agentId, setAgentId] = useState<string>(agents[0]?.id ?? '');
  const [submitting, setSubmitting] = useState(false);

  const [errors, setErrors] = useState<{ prompt?: boolean; name?: boolean }>({});

  useEffect(() => {
    if (!open) return;
    const n = new Date();
    const p = (v: number) => String(v).padStart(2, '0');
    const dt = `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}T${p(n.getHours())}:${p(n.getMinutes())}`;
    setName('');
    setScheduleValue('@once:' + dt);
    setPrompt('');
    setAgentId(agents[0]?.id ?? '');
    setSubmitting(false);
    setErrors({});
  }, [open]);

  const validate = useCallback(() => {
    const next: typeof errors = {};
    if (!name.trim()) {
      next.name = true;
    }
    if (!prompt.trim()) {
      next.prompt = true;
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }, [prompt, name]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;

    setSubmitting(true);
    try {
      const isOneTime = isOneshot(scheduleValue);
      const params: CreateCronTaskParams = {
        name: name.trim(),
        cron: isOneTime ? '@once' : scheduleValue,
        prompt: prompt.trim(),
        recurring: !isOneTime,
        agentId: agentId || undefined,
      };
      await onSubmit(params);
      onOpenChange(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[calc(100vh-4rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('cron.createTitle')}</DialogTitle>
          <DialogDescription>{t('cron.createDesc')}</DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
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
              <p className="text-xs text-destructive">{t('cron.taskNameRequired')}</p>
            )}
          </div>

          <CronSchedulePicker
            value={scheduleValue}
            onChange={setScheduleValue}
          />

          <div className="space-y-2">
            <Label className="text-xs font-medium text-muted-foreground">
              {t('cron.selectAgent')}
            </Label>
            <Select
              value={agentId}
              onValueChange={setAgentId}
            >
              <SelectTrigger className="h-8 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {agents.map((agent) => (
                  <SelectItem key={agent.id} value={agent.id}>
                    {t(agent.titleKey)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-[11px] text-muted-foreground">{t('cron.agentHint')}</p>
          </div>

          <div className="space-y-2">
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
              <p className="text-xs text-destructive">{t('cron.promptRequired')}</p>
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              {t('cron.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={submitting}>
              {submitting ? t('common.loading') : t('cron.createTask')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
