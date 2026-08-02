/**
 * ProviderService — unified business logic layer for provider management.
 *
 * This is the single entry point for all provider operations:
 * - Query (getProviders, getProvider)
 * - Create (createFromPreset, createCustom)
 * - Update (updateProvider)
 * - Delete (with auto-heal for defaults)
 * - Settings (setDefaultProvider, setDefaultModel, getOptions, setOptions)
 * - Model Assembly (getAllModelGroups)
 */

import type {
  ApiProvider,
  CreateProviderRequest,
  UpdateProviderRequest,
  ProviderOptions,
  ProviderModelGroup,
  ProviderModelEntry,
} from '@/types';
import {
  getAllProviders,
  getProvider as dbGetProvider,
  createProvider,
  updateProvider as dbUpdateProvider,
  deleteProvider as dbDeleteProvider,
  getDefaultProviderId,
  setDefaultProviderId,
  setSetting,
  getSetting,
  getProviderOptions,
  setProviderOptions,
  getModelsForProvider,
  upsertProviderModel,
  deleteProviderModel,
} from './db';
import {
  getVendorPresets,
  getPreset,
  getDefaultModelsForProvider,
} from './provider-catalog-sync';
import type { CatalogModel } from './provider-catalog';

// ── Builtin Provider Merge ─────────────────────────────────────────

function mergeBuiltinProvider(provider: ApiProvider): ApiProvider {
  if (!provider.is_builtin || !provider.preset_key) return provider;

  const preset = getPreset(provider.preset_key);
  if (!preset) return provider;

  return {
    ...provider,
    name: provider.name || preset.name,
    protocol: preset.protocol,
    base_url: preset.baseUrl || null,
    api_key: preset.lockedApiKey || null,
  };
}

// ── Masking ────────────────────────────────────────────────────────

const MASK_THRESHOLD = 20;

export function maskProviderForClient(provider: ApiProvider): ApiProvider {
  const merged = mergeBuiltinProvider(provider);
  if (!merged.api_key) return merged;
  if (merged.api_key.length <= MASK_THRESHOLD) {
    return { ...merged, api_key: '••••••••' };
  }
  const visible = merged.api_key.slice(0, 8);
  const hidden = '•'.repeat(Math.min(merged.api_key.length - 8, 20));
  return { ...merged, api_key: visible + hidden };
}

// ── Query ──────────────────────────────────────────────────────────

export function getProviders(): ApiProvider[] {
  ensureProviderExists();
  return getAllProviders().map(mergeBuiltinProvider);
}

export function getProvider(id: string): ApiProvider | undefined {
  const provider = dbGetProvider(id);
  return provider ? mergeBuiltinProvider(provider) : undefined;
}

// ── Create ──────────────────────────────────────────────────────────

import type { CustomModelEntry } from '@/types';

export interface CreateFromPresetInput {
  name?: string;
  api_key?: string;
  base_url?: string;
  role_models_json?: string;
  options_json?: string;
  custom_models?: CustomModelEntry[];
}

export function createFromPreset(presetKey: string, input: CreateFromPresetInput = {}): ApiProvider {
  const preset = getPreset(presetKey);
  if (!preset) throw new Error(`Unknown preset: ${presetKey}`);

  // Builtin provider — only store preset_key, config comes from catalog
  if (preset.builtin) {
    const req: CreateProviderRequest = {
      preset_key: presetKey,
      is_builtin: 1,
      name: input.name || preset.name,
      protocol: preset.protocol,
      base_url: preset.baseUrl,
      api_key: preset.lockedApiKey || '',
    };
    return createProvider(req);
  }

  // Custom provider from preset — store full config
  const req: CreateProviderRequest = {
    name: input.name || preset.name,
    protocol: preset.protocol,
    base_url: input.base_url || preset.baseUrl,
    api_key: input.api_key || '',
    headers_json: '{}',
    role_models_json: input.role_models_json || '{}',
    options_json: input.options_json || '{}',
    notes: preset.descriptionKey,
    preset_key: presetKey,
    is_builtin: 0,
  };

  const provider = createProvider(req);

  if (preset.defaultModels.length > 0) {
    seedDefaultModels(provider.id, preset.defaultModels);
  }

  if (input.custom_models && input.custom_models.length > 0) {
    const startOrder = preset.defaultModels.length;
    for (let i = 0; i < input.custom_models.length; i++) {
      const entry = input.custom_models[i];
      const modelId = entry.modelId.trim();
      if (!modelId) continue;
      const caps = buildModelCapabilities(entry);
      upsertProviderModel({
        provider_id: provider.id,
        model_id: modelId,
        display_name: entry.displayName?.trim() || modelId,
        capabilities_json: caps,
        sort_order: startOrder + i,
      });
    }
  }

  return provider;
}

export function createCustom(input: CreateProviderRequest): ApiProvider {
  return createProvider(input);
}

// ── Update ──────────────────────────────────────────────────────────

export function updateProvider(id: string, data: UpdateProviderRequest): ApiProvider | undefined {
  const result = dbUpdateProvider(id, data);

  if (result && data.custom_models !== undefined) {
    const preset = result.preset_key ? getPreset(result.preset_key) : null;
    const presetModelIds = new Set(preset?.defaultModels.map(m => m.modelId) ?? []);

    // Remove custom models that are no longer in the list
    const existing = getModelsForProvider(id);
    const customIds = new Set(data.custom_models.map(e => e.modelId.trim()));
    for (const m of existing) {
      if (!presetModelIds.has(m.model_id) && !customIds.has(m.model_id)) {
        deleteProviderModel(id, m.model_id);
      }
    }

    // Upsert new custom models
    const startOrder = preset?.defaultModels.length ?? 0;
    data.custom_models.forEach((entry, i) => {
      const trimmed = entry.modelId.trim();
      if (!trimmed) return;
      const caps = buildModelCapabilities(entry);
      upsertProviderModel({
        provider_id: id,
        model_id: trimmed,
        display_name: entry.displayName?.trim() || trimmed,
        capabilities_json: caps,
        sort_order: startOrder + i,
      });
    });
  }

  return result;
}

// ── Delete (with auto-heal) ────────────────────────────────────────

export function deleteProvider(id: string): boolean {
  const provider = dbGetProvider(id);
  if (!provider) return false;

  const currentDefaultId = getDefaultProviderId();
  const globalModelProvider = getSetting('global_default_model_provider');

  const result = dbDeleteProvider(id);

  if (result) {
    if (currentDefaultId === id) {
      const providers = getAllProviders();
      const nextDefault = providers[0];
      if (nextDefault) {
        setDefaultProviderId(nextDefault.id);
      } else {
        setSetting('default_provider_id', '');
        setSetting('global_default_model_provider', '');
        setSetting('global_default_model_selection_id', '');
      }
    }

    if (globalModelProvider === id) {
      setSetting('global_default_model', '');
      setSetting('global_default_model_selection_id', '');
      setSetting('global_default_model_provider', '');
    }

    if (provider.is_builtin === 1) {
      setSetting('builtin_provider_dismissed', '1');
    }
  }

  return result;
}

// ── Settings ───────────────────────────────────────────────────────

export function setDefaultProvider(providerId: string): void {
  setDefaultProviderId(providerId);
}

export function setDefaultModel(modelId: string, selectionId: string, providerId: string): void {
  setSetting('global_default_model', modelId);
  setSetting('global_default_model_selection_id', selectionId);
  setSetting('global_default_model_provider', providerId);
}

export function getDefaultModel(): { model: string; selection_id: string; provider_id: string } | null {
  const model = getSetting('global_default_model');
  const selectionId = getSetting('global_default_model_selection_id');
  const providerId = getSetting('global_default_model_provider');
  if (model && selectionId && providerId) {
    return { model, selection_id: selectionId, provider_id: providerId };
  }
  return null;
}

export function getOptions(providerId: string | null): ProviderOptions {
  if (!providerId || providerId === '__global__') {
    return getProviderOptions('__global__');
  }
  return getProviderOptions(providerId);
}

export function setOptions(providerId: string | null, options: Partial<ProviderOptions>): void {
  if (!providerId || providerId === '__global__') {
    setProviderOptions('__global__', options as ProviderOptions);
    return;
  }
  const existing = getProviderOptions(providerId);
  setProviderOptions(providerId, { ...existing, ...options });
}

// ── Model Assembly ──────────────────────────────────────────────────

export function getAllModelGroups(): ProviderModelGroup[] {
  ensureProviderExists();
  let providers = getAllProviders();

  const currentDefaultId = getDefaultProviderId();
  if (currentDefaultId && !providers.find(p => p.id === currentDefaultId)) {
    const providersAfter = getAllProviders();
    if (providersAfter.length > 0) {
      setDefaultProviderId(providersAfter[0].id);
    } else {
      setSetting('default_provider_id', '');
      setSetting('global_default_model_provider', '');
      setSetting('global_default_model_selection_id', '');
    }
    providers = providersAfter;
  }

  const groups: ProviderModelGroup[] = [];

  for (const provider of providers) {
    const dbModels = getModelsForProvider(provider.id);
    const catalogModels = getDefaultModelsForProvider(provider.preset_key);
    let models: ProviderModelEntry[];

    if (catalogModels.length > 0) {
      // Preset definitions are synced from the remote catalog and are the
      // source of truth for their labels, context windows, and ordering.
      // Keep only database models that are genuinely custom additions.
      const catalogModelIds = new Set(catalogModels.map((model) => model.modelId));
      const catalogSelectionIds = new Set<string>();
      const uniqueCatalogModels = catalogModels.filter((model) => {
        const selectionId = model.selectionId || model.modelId;
        if (catalogSelectionIds.has(selectionId)) return false;
        catalogSelectionIds.add(selectionId);
        return true;
      });
      models = [
        ...uniqueCatalogModels.map((model) => ({
          value: model.modelId,
          selectionId: model.selectionId || model.modelId,
          label: model.displayName || model.modelId,
          contextWindow: model.contextWindow ?? undefined,
          ...(model.efforts ? { efforts: model.efforts } : {}),
        })),
        ...dbModels
          .filter((model) => !catalogModelIds.has(model.model_id))
          .map((model) => ({
            value: model.model_id,
            selectionId: model.model_id,
            label: model.display_name || model.model_id,
            contextWindow: extractContextWindow(model.capabilities_json),
            efforts: extractEfforts(model.capabilities_json),
            capabilities: safeParseJson(model.capabilities_json),
            variants: safeParseJson(model.variants_json),
          })),
      ];
    } else {
      models = dbModels.map((model) => ({
        value: model.model_id,
        selectionId: model.model_id,
        label: model.display_name || model.model_id,
        contextWindow: extractContextWindow(model.capabilities_json),
        efforts: extractEfforts(model.capabilities_json),
        capabilities: safeParseJson(model.capabilities_json),
        variants: safeParseJson(model.variants_json),
      }));
    }

    const roleModels = safeParseJsonRoleModels(provider.role_models_json);
    if (roleModels.default) {
      const exists = models.find(m => m.value === roleModels.default);
      if (!exists) {
        models.unshift({
          value: roleModels.default,
          selectionId: roleModels.default,
          label: roleModels.default,
        });
      }
    }

    if (models.length > 0) {
      groups.push({
        provider_id: provider.id,
        provider_name: provider.name,
        models,
      });
    }
  }

  return groups;
}

// ── Internal Helpers ───────────────────────────────────────────────


function seedDefaultModels(providerId: string, models: CatalogModel[]): void {
  for (let i = 0; i < models.length; i++) {
    const m = models[i];
    const caps = buildModelCapabilities(m);
    upsertProviderModel({
      provider_id: providerId,
      model_id: m.modelId,
      display_name: m.displayName,
      capabilities_json: caps,
      sort_order: i,
    });
  }
}

function buildModelCapabilities(model: { contextWindow?: number; efforts?: string[] }): string {
  const capabilities: Record<string, unknown> = {};
  if (model.contextWindow) capabilities.contextWindow = model.contextWindow;
  const efforts = [...new Set(
    (model.efforts ?? [])
      .filter((effort): effort is string => typeof effort === 'string')
      .map((effort) => effort.trim())
      .filter(Boolean),
  )];
  if (efforts.length) capabilities.efforts = efforts;
  return JSON.stringify(capabilities);
}

function safeParseJson(json: string | undefined | null): Record<string, unknown> {
  if (!json) return {};
  try {
    const parsed = JSON.parse(json);
    if (typeof parsed === 'object' && parsed !== null) return parsed;
  } catch { /* ignore */ }
  return {};
}

function safeParseJsonRoleModels(json: string | undefined | null): Record<string, string> {
  if (!json) return {};
  try {
    const parsed = JSON.parse(json);
    if (typeof parsed === 'object' && parsed !== null) {
      const result: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string') result[k] = v;
      }
      return result;
    }
  } catch { /* ignore */ }
  return {};
}

function extractContextWindow(capabilitiesJson: string | undefined | null): number | undefined {
  if (!capabilitiesJson) return undefined;
  try {
    const caps = JSON.parse(capabilitiesJson);
    if (caps && typeof caps.contextWindow === 'number') return caps.contextWindow;
  } catch { /* ignore */ }
  return undefined;
}

function extractEfforts(capabilitiesJson: string | undefined | null): string[] | undefined {
  const efforts = safeParseJson(capabilitiesJson).efforts;
  if (!Array.isArray(efforts)) return undefined;
  const values = efforts
    .filter((effort): effort is string => typeof effort === 'string')
    .map((effort) => effort.trim())
    .filter(Boolean);
  return values.length > 0 ? values : undefined;
}

// ── Health Check ────────────────────────────────────────────────────

/**
 * Ensure at least one provider exists. If all providers were deleted,
 * auto-create the builtin Zerone Working Plan provider.
 * Does NOT clean up stale references (resolver is read-only).
 */
export function ensureProviderExists(): void {
  const providers = getAllProviders();

  if (providers.length === 0) {
    const builtinPreset = getVendorPresets().find(p => p.builtin);
    if (builtinPreset) {
      const provider = createFromPreset(builtinPreset.key);
      setDefaultProviderId(provider.id);
      console.log('[provider-service] Auto-created builtin provider:', builtinPreset.key);
    }
  }
}
