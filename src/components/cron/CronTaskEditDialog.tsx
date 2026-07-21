'use client';

import { useState, useCallback, useEffect } from 'react';
import { useRouter } from 'next/navigation';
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
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { CaretDown } from '@/components/ui/icon';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';
import { useProviderModels } from '@/hooks/useProviderModels';
import { CronSchedulePicker } from './CronSchedulePicker';
import { useRemoteAgents } from '@/hooks/useRemoteAgents';
import { useAgentActivationStates } from '@/hooks/useAgentActivationStates';
import { getCronModelSelectionValue } from '@/lib/cron/model-selection';
import type { CronTask } from '@/types';

interface CronTaskEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  task: CronTask | null;
  onSubmit: (id: string, updates: { name?: string; prompt?: string; cron?: string; agentId?: string; recurring?: boolean; model?: string; modelSelectionId?: string; providerId?: string }) => Promise<void>;
}

function isOneshot(cron: string): boolean {
  return cron.startsWith('@once');
}

function extractTitle(prompt: string): string {
  const firstLine = prompt.split('\n')[0];
  if (firstLine.length <= 30) return firstLine;
  return firstLine.slice(0, 30) + '…';
}

function buildDefaultDateTime(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

export function CronTaskEditDialog({
  open,
  onOpenChange,
  task,
  onSubmit,
}: CronTaskEditDialogProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const { agents, resolveName } = useRemoteAgents();
  const { activationStates } = useAgentActivationStates();

  const activatedAgents = agents.filter(a => a.enabled && activationStates[a.id]);

  const [name, setName] = useState('');
  const [scheduleValue, setScheduleValue] = useState('');
  const [prompt, setPrompt] = useState('');
  const [agentId, setAgentId] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<{ prompt?: boolean; name?: boolean }>({});

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [selectedModel, setSelectedModel] = useState('');
  const [selectedModelSelectionId, setSelectedModelSelectionId] = useState('');
  const [selectedProviderId, setSelectedProviderId] = useState('');

  const { providerGroups, globalDefaultModel, globalDefaultSelectionId, globalDefaultProvider } = useProviderModels();

  useEffect(() => {
    if (!open || !task) return;
    setName(task.name || extractTitle(task.prompt));
    const schedule = task.cron === '@once'
      ? `@once:${buildDefaultDateTime()}`
      : task.cron;
    setScheduleValue(schedule);
    setPrompt(task.prompt);
    setAgentId(task.agentId ?? agents[0]?.id ?? '');
    setSubmitting(false);
    setErrors({});
    setAdvancedOpen(!!task.model || !!task.providerId);
    const pid = task.providerId || globalDefaultProvider || providerGroups[0]?.provider_id || '';
    setSelectedProviderId(pid);
    const models = providerGroups.find(g => g.provider_id === pid)?.models ?? [];
    const selected = models.find((model) => (
      model.value === (task.model || globalDefaultModel)
      && (!(task.modelSelectionId || globalDefaultSelectionId)
        || model.selectionId === (task.modelSelectionId || globalDefaultSelectionId))
    )) || models[0];
    setSelectedModel(selected?.value || '');
    setSelectedModelSelectionId(selected?.selectionId || '');
  }, [open, task, globalDefaultModel, globalDefaultSelectionId, globalDefaultProvider, providerGroups, agents]);

  const handleModelSelect = useCallback((value: string) => {
    if (value === '__manage__') {
      router.push('/settings#providers');
      return;
    }
    for (const group of providerGroups) {
      const model = group.models.find((m) => (
        getCronModelSelectionValue(group.provider_id, m.selectionId) === value
      ));
      if (model) {
        setSelectedProviderId(group.provider_id);
        setSelectedModel(model.value);
        setSelectedModelSelectionId(model.selectionId);
        return;
      }
    }
  }, [providerGroups, router]);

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
    if (!validate() || !task) return;

    setSubmitting(true);
    try {
      const isOneTime = isOneshot(scheduleValue);
      await onSubmit(task.id, {
        name: name.trim(),
        prompt: prompt.trim(),
        cron: isOneTime ? '@once' : scheduleValue,
        recurring: !isOneTime,
        agentId: agentId || undefined,
        providerId: selectedProviderId || undefined,
        model: selectedModel || undefined,
        modelSelectionId: selectedModelSelectionId || undefined,
      });
      onOpenChange(false);
    } finally {
      setSubmitting(false);
    }
  };

  if (!task) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[calc(100vh-4rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('cron.editTitle')}</DialogTitle>
          <DialogDescription>{t('cron.editDesc')}</DialogDescription>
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
                {activatedAgents.map((agent) => (
                  <SelectItem key={agent.id} value={agent.id}>
                    {resolveName(agent.config.title)}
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

          <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
            <CollapsibleTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full justify-between text-xs text-muted-foreground hover:text-foreground -mx-1"
              >
                {t('cron.advancedSettings')}
                <CaretDown
                  size={14}
                  className={cn('transition-transform', advancedOpen && 'rotate-180')}
                />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent forceMount>
              <div className={cn('space-y-2 pt-2', !advancedOpen && 'hidden')}>
                <Label className="text-xs font-medium text-muted-foreground">
                  {t('cron.selectModel')}
                </Label>
                <Select
                  value={selectedProviderId && selectedModelSelectionId
                    ? getCronModelSelectionValue(selectedProviderId, selectedModelSelectionId)
                    : ''}
                  onValueChange={handleModelSelect}
                >
                  <SelectTrigger className="h-8 text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {providerGroups.map((group, gi) => (
                      <span key={group.provider_id}>
                        {gi > 0 && <SelectSeparator />}
                        <SelectGroup>
                          <SelectLabel>{group.provider_name}</SelectLabel>
                          {group.models.map((m) => (
                            <SelectItem
                              key={getCronModelSelectionValue(group.provider_id, m.selectionId)}
                              value={getCronModelSelectionValue(group.provider_id, m.selectionId)}
                            >
                              {m.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </span>
                    ))}
                    <SelectSeparator />
                    <SelectItem value="__manage__">
                      <span className="text-muted-foreground">{t('cron.manageProviders')}</span>
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </CollapsibleContent>
          </Collapsible>

          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              {t('cron.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={submitting}>
              {submitting ? t('common.loading') : t('cron.saveChanges')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
