'use client';

import type { RemoteProviderPreset } from '@/types';
import { ipcFetch, revealProviderKey } from '@/lib/ipc-fetch';

interface ProviderModelOption {
  value: string;
  selectionId?: string;
}

interface ProviderModelGroup {
  provider_id: string;
  models: ProviderModelOption[];
}

export interface DefaultProviderSelection {
  model: string;
  provider_id: string;
  model_selection_id: string;
}

export type ProviderCatalogSyncReason =
  | 'app-startup'
  | 'new-chat-bootstrap'
  | 'provider-models'
  | 'provider-settings'
  | 'unspecified';

function isPlaintextProviderKey(value: string): boolean {
  const key = value.trim();
  if (!key) return false;
  return !/^\*{4}$/.test(key) && !/^.{4}\*{4}.{4}$/u.test(key);
}

/**
 * Orchestrate provider catalog sync from the client side.
 *
 * The Electron IPC bridge (with JWT auth) is only available client-side,
 * so the client fetches remote presets via `ipcFetch` and POSTs the data
 * to the server route which writes to SQLite.
 *
 * Returns true on success, false on any failure (existing cache is preserved).
 */
export async function syncProviderCatalogRemotely(
  reason: ProviderCatalogSyncReason = 'unspecified',
): Promise<boolean> {
  let remotePresets: RemoteProviderPreset[] | null = null;

  try {
    const result = await ipcFetch('/api/v1/providers');
    if (!result) {
      console.warn('[provider-catalog-sync] ipcFetch returned null');
      return false;
    }
    const json = result as { success?: boolean; data?: unknown };
    if (json.success !== true || !Array.isArray(json.data)) {
      console.warn('[provider-catalog-sync] unexpected response format', json);
      return false;
    }
    const presets = json.data as RemoteProviderPreset[];
    const revealedPresets = await Promise.all(presets.map(async (preset) => {
      if (!preset.lockedApiKey) return preset;
      const apiKey = await revealProviderKey(preset.id);
      return apiKey && isPlaintextProviderKey(apiKey)
        ? { ...preset, lockedApiKey: apiKey }
        : null;
    }));
    if (revealedPresets.some(preset => preset === null)) {
      console.warn('[provider-catalog-sync] provider key reveal incomplete; preserving local catalog');
      return false;
    }
    remotePresets = revealedPresets as RemoteProviderPreset[];
  } catch (err) {
    console.warn('[provider-catalog-sync] remote fetch failed', err);
    return false;
  }

  try {
    const res = await fetch('/api/providers/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ presets: remotePresets, reason }),
    });
    if (!res.ok) {
      console.warn('[provider-catalog-sync] server write failed', res.status);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[provider-catalog-sync] server write errored', err);
    return false;
  }
}

/**
 * Synchronize the provider catalog before deriving the default selection.
 * This keeps New Chat's provider readiness and displayed models in one state.
 */
export async function bootstrapDefaultProvider(): Promise<DefaultProviderSelection> {
  await syncProviderCatalogRemotely('new-chat-bootstrap');

  try {
    const [modelsRes, globalRes] = await Promise.all([
      fetch('/api/providers/models'),
      fetch('/api/providers/options?providerId=__global__'),
    ]);
    const modelsData = modelsRes.ok ? await modelsRes.json() : null;
    const globalData = globalRes.ok ? await globalRes.json() : null;
    const groups = modelsData?.groups as ProviderModelGroup[] | undefined;

    if (!groups || groups.length === 0) {
      return { model: '', provider_id: '', model_selection_id: '' };
    }

    const globalDefaultModel = globalData?.options?.default_model || '';
    const globalDefaultSelectionId = globalData?.options?.default_model_selection_id || '';
    const globalDefaultProvider = globalData?.options?.default_model_provider || '';
    const defaultGroup = groups.find(group => group.provider_id === globalDefaultProvider);
    const hasExplicitDefault = Boolean(globalDefaultModel || globalDefaultSelectionId || globalDefaultProvider);
    const defaultModel = defaultGroup?.models.find(model => (
      model.selectionId === globalDefaultSelectionId && model.value === globalDefaultModel
    ));

    if (defaultGroup && defaultModel) {
      return {
        model: defaultModel.value,
        provider_id: defaultGroup.provider_id,
        model_selection_id: defaultModel.selectionId || defaultModel.value,
      };
    }

    if (hasExplicitDefault) {
      await fetch('/api/providers/options', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          providerId: '__global__',
          options: {
            default_model: '',
            default_model_selection_id: '',
            default_model_provider: '',
          },
        }),
      });
    }

    const group = defaultGroup?.models.length ? defaultGroup : groups.find(entry => entry.models.length > 0);
    const model = group?.models[0];
    if (!group || !model) {
      return { model: '', provider_id: '', model_selection_id: '' };
    }

    return {
      model: model.value,
      provider_id: group.provider_id,
      model_selection_id: model.selectionId || model.value,
    };
  } catch {
    return { model: '', provider_id: '', model_selection_id: '' };
  }
}
