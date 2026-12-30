'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { useAppRouter } from '@/hooks/useAppRouter';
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
import { getCronClientErrorMessage } from '@/lib/cron-client';
import type { CronTask } from '@/types';

interface CronTaskEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  task: CronTask | null;
  accountContextKey?: string;
  onSubmit: (id: string, updates: { name?: string; prompt?: string; cron?: string; agentId?: string; model?: string; modelSelectionId?: string; providerId?: string }) => Promise<void>;
}

function extractTitle(prompt: string): string {
  const firstLine = prompt.split('\n')[0];
  if (firstLine.length <= 30) return firstLine;
  return firstLine.slice(0, 30) + '…';
}

export function CronTaskEditDialogForm({
  open,
  onOpenChange,
  task,
  accountContextKey,
  onSubmit,
}: CronTaskEditDialogProps) {
  const { t } = useTranslation();
  const router = useAppRouter();
  const { agents, resolveName } = useRemoteAgents();
  const { activationStates } = useAgentActivationStates();

  const activatedAgents = agents.filter(a => a.enabled && activationStates[a.id]);

  const [name, setName] = useState('');
  const [scheduleValue, setScheduleValue] = useState('');
  const [prompt, setPrompt] = useState('');
  const [agentId, setAgentId] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [errors, setErrors] = useState<{ prompt?: boolean; name?: boolean }>({});

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [selectedModel, setSelectedModel] = useState('');
  const [selectedModelSelectionId, setSelectedModelSelectionId] = useState('');
  const [selectedProviderId, setSelectedProviderId] = useState('');
  const initTargetRef = useRef<string | null>(null);
  const modelTouchedRef = useRef(false);

  const { providerGroups, globalDefaultModel, globalDefaultSelectionId, globalDefaultProvider } = useProviderModels();

  useEffect(() => {
    if (!open || !task) {
      initTargetRef.current = null;
      modelTouchedRef.current = false;
      return;
    }
    const targetKey = `${accountContextKey ?? ''}:${task.id}`;
    if (initTargetRef.current === targetKey) return;
    initTargetRef.current = targetKey;
    modelTouchedRef.current = false;
    setName(task.name || extractTitle(task.prompt));
    setScheduleValue(task.cron);
    setPrompt(task.prompt);
    setAgentId(task.agentId ?? agents[0]?.id ?? '');
    setSubmitting(false);
    setSubmitError(null);
    setErrors({});
    setAdvancedOpen(!!task.model || !!task.providerId);
    const preferredModel = task.model || globalDefaultModel || '';
    const pid = task.providerId || globalDefaultProvider || providerGroups[0]?.provider_id || '';
    setSelectedProviderId(pid);
    const models = providerGroups.find(g => g.provider_id === pid)?.models ?? [];
    const selected = models.find((model) => (
      model.value === preferredModel
      && (!(task.modelSelectionId || globalDefaultSelectionId)
        || model.selectionId === (task.modelSelectionId || globalDefaultSelectionId))
    )) || models.find((model) => model.value === preferredModel);
    setSelectedModel(selected?.value || preferredModel);
    setSelectedModelSelectionId(
      selected?.selectionId || task.modelSelectionId || globalDefaultSelectionId || '',
    );
  }, [open, task, accountContextKey, globalDefaultModel, globalDefaultSelectionId, globalDefaultProvider, providerGroups, agents]);

  // A late-arriving model catalogue may resolve the stored model's selection id
  // or fill an initially empty default, but must never reset the user's draft.
  useEffect(() => {
    if (!open || !task || modelTouchedRef.current || providerGroups.length === 0) return;
    const group = providerGroups.find(g => g.provider_id === selectedProviderId)
      ?? providerGroups.find(g => g.provider_id === task.providerId)
      ?? providerGroups.find(g => g.provider_id === globalDefaultProvider)
      ?? providerGroups[0];
    if (!group) return;
    const matched = group.models.find((model) => (
      model.value === selectedModel
      && (!selectedModelSelectionId || model.selectionId === selectedModelSelectionId)
    )) ?? (selectedModel ? group.models.find((model) => model.value === selectedModel) : undefined);
    if (matched) {
      if (selectedProviderId !== group.provider_id) setSelectedProviderId(group.provider_id);
      if (selectedModel !== matched.value) setSelectedModel(matched.value);
      if (!selectedModelSelectionId || selectedModelSelectionId !== matched.selectionId) {
        setSelectedModelSelectionId(matched.selectionId);
      }
      return;
    }
    if (selectedModel) return;
    const defaultPid = globalDefaultProvider || group.provider_id;
    const defaultGroup = providerGroups.find(g => g.provider_id === defaultPid) ?? group;
    const fallback = defaultGroup.models.find((model) => (
      model.value === globalDefaultModel
      && (!globalDefaultSelectionId || model.selectionId === globalDefaultSelectionId)
    )) ?? defaultGroup.models[0];
    if (!fallback) return;
    setSelectedProviderId(defaultGroup.provider_id);
    setSelectedModel(fallback.value);
    setSelectedModelSelectionId(fallback.selectionId);
  }, [
    open,
    task,
    providerGroups,
    globalDefaultModel,
    globalDefaultSelectionId,
    globalDefaultProvider,
    selectedProviderId,
    selectedModel,
    selectedModelSelectionId,
  ]);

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
        modelTouchedRef.current = true;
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
    setSubmitError(null);
    try {
      await onSubmit(task.id, {
        name: name.trim(),
        prompt: prompt.trim(),
        cron: scheduleValue,
        agentId: agentId || undefined,
        providerId: selectedProviderId || undefined,
        model: selectedModel || undefined,
        modelSelectionId: selectedModelSelectionId || undefined,
      });
      onOpenChange(false);
    } catch (error) {
      setSubmitError(getCronClientErrorMessage(error, t));
    } finally {
      setSubmitting(false);
    }
  };

  if (!task) return null;

  return (
    <>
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

          {submitError && (
            <p role="alert" className="text-xs text-destructive">{submitError}</p>
          )}

          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              {t('cron.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={submitting}>
              {submitting ? t('common.loading') : t('cron.saveChanges')}
            </Button>
          </DialogFooter>
        </form>
    </>
  );
}

export function CronTaskEditDialog(props: CronTaskEditDialogProps) {
  const { t } = useTranslation();
  if (!props.task) return null;
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="max-w-lg max-h-[calc(100vh-4rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('cron.editTitle')}</DialogTitle>
          <DialogDescription>{t('cron.editDesc')}</DialogDescription>
        </DialogHeader>
        <CronTaskEditDialogForm {...props} />
      </DialogContent>
    </Dialog>
  );
}
