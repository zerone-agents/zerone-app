'use client';

import { useCallback } from 'react';

async function apiFetch(url: string, options?: RequestInit) {
  const res = await fetch(url, options);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Request failed: ${res.status}`);
  }
  return res.json();
}

export function useProviderMutations(onChanged: () => void) {
  const createFromPreset = useCallback(
    async (presetKey: string, input: Record<string, unknown>) => {
      const data = await apiFetch('/api/providers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preset_key: presetKey, ...input }),
      });
      onChanged();
      return data.provider;
    },
    [onChanged]
  );

  const updateProvider = useCallback(
    async (id: string, input: Record<string, unknown>) => {
      const data = await apiFetch(`/api/providers/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      onChanged();
      return data.provider;
    },
    [onChanged]
  );

  const deleteProvider = useCallback(
    async (id: string) => {
      await apiFetch(`/api/providers/${id}`, { method: 'DELETE' });
      onChanged();
    },
    [onChanged]
  );

  const setDefault = useCallback(
    async (id: string) => {
      await apiFetch('/api/providers/set-default', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider_id: id }),
      });
      onChanged();
    },
    [onChanged]
  );

  const setDefaultModel = useCallback(
    async (modelId: string, selectionId: string, providerId: string) => {
      await apiFetch('/api/providers/options', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          providerId: '__global__',
          options: { default_model: modelId, default_model_selection_id: selectionId, default_model_provider: providerId },
        }),
      });
      onChanged();
    },
    [onChanged]
  );

  const updateOptions = useCallback(
    async (providerId: string, options: Record<string, unknown>) => {
      await apiFetch('/api/providers/options', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId, options }),
      });
      onChanged();
    },
    [onChanged]
  );

  return {
    createFromPreset,
    updateProvider,
    deleteProvider,
    setDefault,
    setDefaultModel,
    updateOptions,
  };
}
