import { useState, useCallback, useEffect, useMemo } from 'react';
import type { ProviderModelGroup, ProviderModelEntry } from '@/types';
import { useProviderVersion } from './useProviderContext';
import { syncProviderCatalogRemotely } from '@/lib/provider-catalog-client';

// Default model options — used as fallback when API is unavailable
export const DEFAULT_MODEL_OPTIONS = [
  { value: 'sonnet', label: 'Sonnet 4.6' },
  { value: 'opus', label: 'Opus 4.6' },
  { value: 'haiku', label: 'Haiku 4.5' },
];

export interface UseProviderModelsReturn {
  providerGroups: ProviderModelGroup[];
  currentProviderIdValue: string;
  modelOptions: ProviderModelEntry[];
  currentModelOption: ProviderModelEntry | undefined;
  /** Global default model (model value) */
  globalDefaultModel: string | undefined;
  /** Global default model's provider-local catalogue selection identity */
  globalDefaultSelectionId: string | undefined;
  /** Global default model's provider ID */
  globalDefaultProvider: string | undefined;
}

export function useProviderModels(
  providerId?: string,
  modelName?: string,
  modelSelectionId?: string,
): UseProviderModelsReturn {
  const [providerGroups, setProviderGroups] = useState<ProviderModelGroup[]>([]);
  const [defaultProviderId, setDefaultProviderId] = useState<string>('');
  const [globalDefaultModel, setGlobalDefaultModel] = useState<string | undefined>();
  const [globalDefaultProvider, setGlobalDefaultProvider] = useState<string | undefined>();
  const [globalDefaultSelectionId, setGlobalDefaultSelectionId] = useState<string | undefined>();
  const providerVersion = useProviderVersion();

  const syncCatalog = useCallback(async () => {
    try {
      await syncProviderCatalogRemotely();
    } catch {
      // best-effort sync, ignore errors
    }
  }, []);

  const fetchAll = useCallback(() => {
    fetch('/api/providers/models')
      .then((r) => r.json())
      .then((data) => {
        if (data.groups && data.groups.length > 0) {
          setProviderGroups(data.groups);
        } else {
          setProviderGroups([]);
        }
        setDefaultProviderId(data.default_provider_id || '');
      })
      .catch(() => {
        setProviderGroups([]);
        setDefaultProviderId('');
      });

    // Fetch global default model
    fetch('/api/providers/options?providerId=__global__')
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        setGlobalDefaultModel(data?.options?.default_model || undefined);
        setGlobalDefaultProvider(data?.options?.default_model_provider || undefined);
        setGlobalDefaultSelectionId(data?.options?.default_model_selection_id || undefined);
      })
      .catch(() => {});
  }, []);

  // Load on mount and re-fetch when provider version changes
  useEffect(() => {
    syncCatalog().then(fetchAll);
  }, [syncCatalog, fetchAll, providerVersion]);

  // Derive flat model list for current provider
  // Use globalDefaultProvider as fallback instead of the legacy default_provider_id
  const currentProviderIdValue = providerId || globalDefaultProvider || defaultProviderId || (providerGroups[0]?.provider_id ?? '');
  const modelOptions = useMemo(() => {
    const group = providerGroups.find(g => g.provider_id === currentProviderIdValue) || providerGroups[0];
    return (group?.models && group.models.length > 0) ? group.models : [];
  }, [providerGroups, currentProviderIdValue]);

  const currentModelValue = modelName || '';
  const currentModelOption = useMemo(() => {
    if (modelSelectionId) {
      const selected = modelOptions.find((m) => (
        m.selectionId === modelSelectionId && m.value === currentModelValue
      ));
      if (selected) return selected;
    }
    return modelOptions.find((m) => m.value === currentModelValue) || modelOptions[0];
  }, [modelOptions, currentModelValue, modelSelectionId]);

  return {
    providerGroups,
    currentProviderIdValue,
    modelOptions,
    currentModelOption,
    globalDefaultModel,
    globalDefaultProvider,
    globalDefaultSelectionId,
  };
}
