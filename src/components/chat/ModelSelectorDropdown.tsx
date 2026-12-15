'use client';

import { useRef, useState, useEffect, useCallback } from 'react';
import { useAppRouter } from '@/hooks/useAppRouter';
import { CaretDown, Gear } from '@/components/ui/icon';
import { cn } from '@/lib/utils';
import { isContextOverflowRisk } from '@/lib/model-switch-guard';
import { getModelDisplayLabel, getSelectedModelOptionIndex, isModelSelectionDefault } from '@/lib/model-selector-selection';
import { useTranslation } from '@/hooks/useTranslation';
import type { TranslationKey } from '@/i18n';
import { PromptInputButton } from '@/components/ai-elements/prompt-input';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import type { ProviderModelGroup } from '@/types';
import {
  CommandList,
  CommandListSearch,
  CommandListItems,
  CommandListItem,
  CommandListGroup,
  CommandListFooter,
  CommandListFooterAction,
} from '@/components/patterns';

interface ModelOption {
  value: string;
  selectionId: string;
  label: string;
}

interface ModelSelectorDropdownProps {
  currentModelValue: string;
  currentProviderIdValue: string;
  providerGroups: ProviderModelGroup[];
  modelOptions: ModelOption[];
  onModelChange?: (model: string) => void;
  onProviderModelChange?: (providerId: string, model: string, selectionId: string) => void;
  /** Current absolute token usage of the conversation; used to guard switches to smaller-context models. */
  currentUsedTokens?: number;
  /** Global default model value */
  globalDefaultModel?: string;
  /** Global default model's provider ID */
  globalDefaultProvider?: string;
  /** Global default model's provider-local selection ID */
  globalDefaultSelectionId?: string;
  /** Stable catalogue identity for a catalog alias that shares the same API model ID. */
  selectedSelectionId?: string | null;
  cachedDisplayName?: string;
  onDisplayNameResolved?: (displayName: string) => void;
}

export function ModelSelectorDropdown({
  currentModelValue,
  currentProviderIdValue,
  providerGroups,
  modelOptions,
  onModelChange,
  onProviderModelChange,
  currentUsedTokens,
  globalDefaultModel,
  globalDefaultProvider,
  globalDefaultSelectionId,
  selectedSelectionId,
  cachedDisplayName,
  onDisplayNameResolved,
}: ModelSelectorDropdownProps) {
  const { t } = useTranslation();
  const router = useAppRouter();
  const isZh = t('nav.settings') === '设置';
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelSearch, setModelSearch] = useState('');
  const [pendingSwitch, setPendingSwitch] = useState<{
    providerId: string;
    modelValue: string;
    optionIndex: number;
  } | null>(null);

  const currentModelOptionIndex = getSelectedModelOptionIndex(
    modelOptions,
    currentModelValue,
    selectedSelectionId,
  );
  const currentModelOption = modelOptions[currentModelOptionIndex] || modelOptions[0];

  useEffect(() => {
    if (currentModelValue && currentModelOption?.label) {
      onDisplayNameResolved?.(currentModelOption.label);
    }
  }, [currentModelOption?.label, currentModelValue, onDisplayNameResolved]);

  // Is the currently displayed model the global default?
  const isCurrentDefault = isModelSelectionDefault({
    providerId: currentProviderIdValue,
    modelId: currentModelValue,
    selectionId: selectedSelectionId,
    defaultProviderId: globalDefaultProvider,
    defaultModelId: globalDefaultModel,
    defaultSelectionId: globalDefaultSelectionId,
  });

  // Click outside to close model menu
  useEffect(() => {
    if (!modelMenuOpen) return;
    const handler = (e: MouseEvent) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
        setModelSearch('');
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [modelMenuOpen]);

  const doSwitch = useCallback((providerId: string, modelValue: string, selectionId: string) => {
    onModelChange?.(modelValue);
    onProviderModelChange?.(providerId, modelValue, selectionId);
    setModelMenuOpen(false);
    setModelSearch('');
  }, [onModelChange, onProviderModelChange]);

  const handleModelSelect = useCallback((providerId: string, modelValue: string, optionIndex: number) => {
    const targetModel = providerGroups
      .find((g) => g.provider_id === providerId)
      ?.models[optionIndex];
    if (isContextOverflowRisk(currentUsedTokens, targetModel?.contextWindow)) {
      setPendingSwitch({ providerId, modelValue, optionIndex });
      setModelMenuOpen(false);
      setModelSearch('');
      return;
    }
    doSwitch(providerId, modelValue, targetModel?.selectionId || modelValue);
  }, [providerGroups, currentUsedTokens, doSwitch]);

  const mq = modelSearch.toLowerCase();
  const filteredGroups = providerGroups.map(group => ({
    ...group,
    models: group.models
      .map((option, catalogIndex) => ({ ...option, catalogIndex }))
      .filter(opt => !mq || opt.label.toLowerCase().includes(mq) || group.provider_name.toLowerCase().includes(mq)),
  })).filter(group => group.models.length > 0);

  return (
    <div className="relative" ref={modelMenuRef}>
      <PromptInputButton
        onClick={() => setModelMenuOpen((prev) => !prev)}
        disabled={!currentModelValue}
      >
        {currentModelValue ? (
          <span className="text-xs font-mono">
            {getModelDisplayLabel(currentModelOption, cachedDisplayName, currentModelValue)}
          </span>
        ) : (
          <span className="h-3 w-16 animate-pulse rounded bg-muted" aria-hidden="true" />
        )}
        {isCurrentDefault && (
          <span className="text-[9px] px-1 py-0 rounded bg-primary/10 text-primary font-medium ml-0.5">
            {isZh ? '默认' : 'Default'}
          </span>
        )}
        <CaretDown size={10} className={cn("transition-transform duration-200", modelMenuOpen && "rotate-180")} />
      </PromptInputButton>

      {modelMenuOpen && (
        <CommandList className="w-64 mb-1.5">
          <CommandListSearch
            placeholder={t('composer.searchModels' as TranslationKey)}
            value={modelSearch}
            onChange={setModelSearch}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setModelMenuOpen(false);
                setModelSearch('');
              }
            }}
          />
          <CommandListItems>
            {filteredGroups.map((group, groupIdx) => (
              <CommandListGroup
                key={group.provider_id}
                label={group.provider_name}
                separator={groupIdx > 0}
              >
                <div className="py-0.5">
                  {group.models.map((opt) => {
                    const isActive = group.provider_id === currentProviderIdValue
                      && getSelectedModelOptionIndex(
                        providerGroups.find((entry) => entry.provider_id === group.provider_id)?.models ?? [],
                        currentModelValue,
                        selectedSelectionId,
                      ) === opt.catalogIndex;
                    const isDefault = isModelSelectionDefault({
                      providerId: group.provider_id,
                      modelId: opt.value,
                      selectionId: opt.selectionId,
                      defaultProviderId: globalDefaultProvider,
                      defaultModelId: globalDefaultModel,
                      defaultSelectionId: globalDefaultSelectionId,
                    });
                    return (
                      <CommandListItem
                        key={opt.selectionId}
                        active={isActive}
                        onClick={() => handleModelSelect(group.provider_id, opt.value, opt.catalogIndex)}
                        className="justify-between"
                      >
                        <span className="font-mono text-xs flex items-center gap-1.5">
                          {opt.label}
                          {isDefault && (
                            <span className="text-[9px] px-1 py-0 rounded bg-primary/10 text-primary font-medium">
                              {isZh ? '默认' : 'Default'}
                            </span>
                          )}
                        </span>
                        {isActive && <span className="text-xs">&#10003;</span>}
                      </CommandListItem>
                    );
                  })}
                </div>
              </CommandListGroup>
            ))}
            {filteredGroups.length === 0 && (
              <div className="px-3 py-3 text-center text-xs text-muted-foreground">
                No models found
              </div>
            )}
          </CommandListItems>
          <CommandListFooter>
            <CommandListFooterAction onClick={() => { setModelMenuOpen(false); setModelSearch(''); router.push('/settings#providers'); }}>
              <Gear size={14} />
              {t('composer.manageProviders' as TranslationKey)}
            </CommandListFooterAction>
          </CommandListFooter>
        </CommandList>
      )}
      <AlertDialog open={!!pendingSwitch} onOpenChange={(open) => { if (!open) setPendingSwitch(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('modelSwitch.warningTitle' as TranslationKey)}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('modelSwitch.warningDescription' as TranslationKey, {
                model: pendingSwitch
                  ? (providerGroups
                      .find((g) => g.provider_id === pendingSwitch.providerId)
                      ?.models[pendingSwitch.optionIndex]?.label ?? pendingSwitch.modelValue)
                  : '',
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pendingSwitch) {
                  const target = providerGroups
                    .find((g) => g.provider_id === pendingSwitch.providerId)
                    ?.models[pendingSwitch.optionIndex];
                  doSwitch(pendingSwitch.providerId, pendingSwitch.modelValue, target?.selectionId || pendingSwitch.modelValue);
                  setPendingSwitch(null);
                }
              }}
            >
              {t('modelSwitch.switchAnyway' as TranslationKey)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
