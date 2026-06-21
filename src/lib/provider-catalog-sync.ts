'use client';

import {
  getAllProviderPresets,
  getProviderPreset,
  clearProviderPresets,
  upsertProviderPreset,
} from '@/lib/db/provider-presets';
import type { CatalogModel, PresetField, VendorPreset, Protocol, AuthStyle } from '@/lib/provider-catalog';
import type { RemoteProviderPreset, RemoteProviderField } from '@/types';

let memoryCache: VendorPreset[] | null = null;

function toNow(): string {
  return new Date().toISOString().replace('T', ' ').split('.')[0];
}

function remoteFieldToPresetField(field: RemoteProviderField): PresetField {
  return {
    key: field.key,
    labelKey: field.labelEn || field.label || `provider.field.${field.key}`,
    type: field.type,
    placeholderKey: field.placeholderEn || field.placeholder,
    required: field.required,
    secret: field.secret,
    options: field.options,
  };
}

function dbPresetToVendorPreset(row: import('@/lib/db/provider-presets').DbProviderPreset): VendorPreset {
  let defaultModels: CatalogModel[] = [];
  try {
    const parsed = JSON.parse(row.default_models_json);
    if (Array.isArray(parsed)) defaultModels = parsed as CatalogModel[];
  } catch { /* ignore */ }

  let fields: PresetField[] = [];
  try {
    const parsed = JSON.parse(row.fields_json);
    if (Array.isArray(parsed)) fields = (parsed as RemoteProviderField[]).map(remoteFieldToPresetField);
  } catch { /* ignore */ }

  return {
    key: row.key,
    name: row.name,
    descriptionKey: row.description_en || row.description,
    protocol: row.protocol as Protocol,
    authStyle: row.auth_style as AuthStyle,
    baseUrl: row.base_url,
    defaultModels,
    fields,
    iconKey: row.icon_key,
    builtin: row.builtin === 1,
    lockedApiKey: row.locked_api_key,
  };
}

export function getVendorPresets(): VendorPreset[] {
  if (memoryCache) return memoryCache;
  const rows = getAllProviderPresets();
  memoryCache = rows.map(dbPresetToVendorPreset);
  return memoryCache;
}

export function getPreset(key: string): VendorPreset | undefined {
  if (memoryCache) return memoryCache.find(p => p.key === key);
  const row = getProviderPreset(key);
  return row ? dbPresetToVendorPreset(row) : undefined;
}

export function getDefaultModelsForProvider(presetKey?: string | null): CatalogModel[] {
  if (!presetKey) return [];
  const preset = getPreset(presetKey);
  return preset?.defaultModels ?? [];
}

export function clearProviderCatalogCache(): void {
  memoryCache = null;
}

async function ipcFetchWrapper(path: string): Promise<unknown | null> {
  const mock = (globalThis as Record<string, unknown>).__MOCK_IPC_FETCH;
  if (mock !== undefined && mock !== null) return mock as unknown | null;
  const { ipcFetch } = await import('@/lib/ipc-fetch');
  return ipcFetch(path);
}

export async function syncProviderCatalog(): Promise<boolean> {
  const result = await ipcFetchWrapper('/api/v1/providers');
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
  const syncedAt = toNow();
  const db = (await import('@/lib/db/connection')).getDb();

  db.transaction(() => {
    clearProviderPresets();
    for (const preset of presets) {
      upsertProviderPreset({
        key: preset.key,
        name: preset.name,
        description: preset.description,
        description_en: preset.descriptionEn,
        protocol: preset.protocol,
        auth_style: preset.authStyle,
        base_url: preset.baseUrl,
        default_models_json: JSON.stringify(preset.defaultModels ?? []),
        fields_json: JSON.stringify(preset.fields ?? []),
        icon_key: preset.iconKey,
        builtin: preset.builtin ? 1 : 0,
        locked_api_key: preset.lockedApiKey,
        created_at: preset.createdAt,
        updated_at: preset.updatedAt,
        synced_at: syncedAt,
      });
    }
  })();

  memoryCache = null;
  return true;
}
