'use client';

import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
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
import { getActivatedDefaultAgent } from '@/lib/agent-selection';
import {
  getCronBoundModelFallbackOption,
  getCronModelSelectionValue,
  getCronModelSubmitFields,
  resolveCronModelSelection,
  type CronModelSelection,
} from '@/lib/cron/model-selection';
import { getCronClientErrorMessage } from '@/lib/cron-client';
import { getCronAgentSelectOptions } from '@/lib/cron/agent-options';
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
  const [manualSelection, setManualSelection] = useState<CronModelSelection | null>(null);
  const initTargetRef = useRef<string | null>(null);
  const agentTouchedRef = useRef(false);

  const { providerGroups, globalDefaultModel, globalDefaultSelectionId, globalDefaultProvider } = useProviderModels();
  const activatedDefaultAgent = getActivatedDefaultAgent(agents, activationStates);
  const defaultAgentId = activatedDefaultAgent?.id ?? activatedAgents[0]?.id ?? '';
  const effectiveAgentId = agentId || task?.agentId || '';
  const agentOptions = getCronAgentSelectOptions(
    activatedAgents,
    agents,
    effectiveAgentId,
    resolveName,
  );
  const taskModelBinding = useMemo(() => (task ? {
    providerId: task.providerId,
    model: task.model,
    modelSelectionId: task.modelSelectionId,
  } : null), [task]);
  const selectedModel = useMemo(() => resolveCronModelSelection({
    providerGroups,
    manual: manualSelection,
    taskBinding: taskModelBinding,
    defaultSetting: {
      providerId: globalDefaultProvider,
      model: globalDefaultModel,
      selectionId: globalDefaultSelectionId,
    },
  }), [
    providerGroups,
    manualSelection,
    taskModelBinding,
    globalDefaultProvider,
    globalDefaultModel,
    globalDefaultSelectionId,
  ]);
  const unavailableBoundModel = useMemo(() => getCronBoundModelFallbackOption(
    providerGroups,
    selectedModel,
    taskModelBinding,
    t('cron.modelUnavailableInCatalog'),
  ), [providerGroups, selectedModel, taskModelBinding, t]);

  useEffect(() => {
    if (!open || !task) {
      initTargetRef.current = null;
      agentTouchedRef.current = false;
      return;
    }
    const targetKey = `${accountContextKey ?? ''}:${task.id}`;
    if (initTargetRef.current === targetKey) return;
    initTargetRef.current = targetKey;
    agentTouchedRef.current = false;
    setName(task.name || extractTitle(task.prompt));
    setScheduleValue(task.cron);
    setPrompt(task.prompt);
    setAgentId(task.agentId ?? defaultAgentId);
    setManualSelection(null);
    setSubmitting(false);
    setSubmitError(null);
    setErrors({});
    setAdvancedOpen(!!task.model || !!task.providerId);
  }, [open, task, accountContextKey, defaultAgentId]);

  // Fill the default agent when the list arrives late for unbound tasks,
  // unless the user already picked one. Never touch prompt/name drafts.
  useEffect(() => {
    if (!open || !task || task.agentId || agentTouchedRef.current || agentId || !defaultAgentId) return;
    setAgentId(defaultAgentId);
  }, [open, task, agentId, defaultAgentId]);

  const handleAgentSelect = useCallback((value: string) => {
    agentTouchedRef.current = true;
    setAgentId(value);
  }, []);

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
        setManualSelection({
          providerId: group.provider_id,
          model: model.value,
          selectionId: model.selectionId,
        });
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
        agentId: effectiveAgentId || undefined,
        ...getCronModelSubmitFields(selectedModel),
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
              value={effectiveAgentId}
              onValueChange={handleAgentSelect}
            >
              <SelectTrigger className="h-8 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {agentOptions.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.label}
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
                  value={selectedModel?.providerId && selectedModel.selectionId
                    ? getCronModelSelectionValue(selectedModel.providerId, selectedModel.selectionId)
                    : ''}
                  onValueChange={handleModelSelect}
                >
                  <SelectTrigger className="h-8 text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {unavailableBoundModel && (
                      <SelectGroup>
                        <SelectItem value={unavailableBoundModel.value}>
                          {unavailableBoundModel.label}
                        </SelectItem>
                      </SelectGroup>
                    )}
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
                {unavailableBoundModel && (
                  <p className="text-[11px] text-muted-foreground">
                    {t('cron.modelUnavailableInCatalog')}
                  </p>
                )}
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
