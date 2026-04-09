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
} from './db';
import {
  VENDOR_PRESETS,
  getPreset,
  getDefaultModelsForProvider,
  findPresetForLegacy,
} from './provider-catalog';
import { getContextWindow } from './model-context';

// ── Masking ────────────────────────────────────────────────────────

const MASK_THRESHOLD = 20;

export function maskProviderForClient(provider: ApiProvider): ApiProvider {
  if (!provider.api_key) return provider;
  if (provider.api_key.length <= MASK_THRESHOLD) {
    return { ...provider, api_key: '••••••••' };
  }
  const visible = provider.api_key.slice(0, 8);
  const hidden = '•'.repeat(Math.min(provider.api_key.length - 8, 20));
  return { ...provider, api_key: visible + hidden };
}

// ── Query ──────────────────────────────────────────────────────────

export function getProviders(): ApiProvider[] {
  return getAllProviders();
}

export function getProvider(id: string): ApiProvider | undefined {
  return dbGetProvider(id);
}

// ── Create ──────────────────────────────────────────────────────────

export interface CreateFromPresetInput {
  api_key?: string;
  base_url?: string;
  env_overrides_json?: string;
  role_models_json?: string;
  options_json?: string;
}

export function createFromPreset(presetKey: string, input: CreateFromPresetInput = {}): ApiProvider {
  const preset = getPreset(presetKey);
  if (!preset) throw new Error(`Unknown preset: ${presetKey}`);

  const mergedEnvOverrides = mergeEnvOverrides(
    preset.defaultEnvOverrides,
    input.env_overrides_json,
    preset.authStyle,
    input.api_key,
  );

  const roleModelsJson = input.role_models_json || JSON.stringify(preset.defaultRoleModels || {});

  const req: CreateProviderRequest = {
    name: preset.name,
    protocol: preset.protocol,
    base_url: input.base_url || preset.baseUrl,
    api_key: preset.builtin ? preset.lockedApiKey || '' : input.api_key || '',
    headers_json: '{}',
    env_overrides_json: mergedEnvOverrides,
    role_models_json: roleModelsJson,
    options_json: input.options_json || '{}',
    notes: preset.description,
    preset_key: presetKey,
    is_builtin: preset.builtin ? 1 : 0,
  };

  const provider = createProvider(req);

  if (preset.defaultModels.length > 0) {
    seedDefaultModels(provider.id, preset.defaultModels);
  }

  return provider;
}

export function createCustom(input: CreateProviderRequest): ApiProvider {
  return createProvider(input);
}

// ── Update ──────────────────────────────────────────────────────────

export function updateProvider(id: string, data: UpdateProviderRequest): ApiProvider | undefined {
  return dbUpdateProvider(id, data);
}

// ── Delete (with auto-heal) ────────────────────────────────────────

export function deleteProvider(id: string): boolean {
  const provider = dbGetProvider(id);
  if (!provider) return false;

  const currentDefaultId = getDefaultProviderId();
  const globalModel = getSetting('global_default_model');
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
      }
    }

    if (globalModelProvider === id) {
      setSetting('global_default_model', '');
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

export function setDefaultModel(modelId: string, providerId: string): void {
  setSetting('global_default_model', modelId);
  setSetting('global_default_model_provider', providerId);
}

export function getDefaultModel(): { model: string; provider_id: string } | null {
  const model = getSetting('global_default_model');
  const providerId = getSetting('global_default_model_provider');
  if (model && providerId) {
    return { model, provider_id: providerId };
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
  let providers = getAllProviders();

  const currentDefaultId = getDefaultProviderId();
  if (currentDefaultId && !providers.find(p => p.id === currentDefaultId)) {
    const providersAfter = getAllProviders();
    if (providersAfter.length > 0) {
      setDefaultProviderId(providersAfter[0].id);
    } else {
      setSetting('default_provider_id', '');
      setSetting('global_default_model_provider', '');
    }
    providers = providersAfter;
  }

  const groups: ProviderModelGroup[] = [];

  for (const provider of providers) {
    if (provider.protocol === 'gemini-image') continue;

    const preset = findPresetForLegacy(provider.base_url || undefined, provider.protocol);
    const sdkProxyOnly = preset?.sdkProxyOnly ?? false;

    let models: ProviderModelEntry[] = [];

    const dbModels = getModelsForProvider(provider.id);
    if (dbModels.length > 0) {
      models = dbModels.map(m => ({
        value: m.model_id,
        label: m.display_name || m.model_id,
        upstreamModelId: m.upstream_model_id || undefined,
        contextWindow: extractContextWindow(m.capabilities_json),
        capabilities: safeParseJson(m.capabilities_json),
        variants: safeParseJson(m.variants_json),
      }));
    }

    const catalogModels = getDefaultModelsForProvider(
      provider.protocol,
      provider.base_url || '',
    );
    const dbIds = new Set(models.map(m => m.value));
    for (const cm of catalogModels) {
      if (!dbIds.has(cm.modelId)) {
        models.push({
          value: cm.modelId,
          label: cm.displayName || cm.modelId,
          upstreamModelId: cm.upstreamModelId,
          contextWindow: cm.capabilities?.contextWindow ?? getContextWindow(cm.modelId) ?? undefined,
        });
      }
    }

    const roleModels = safeParseJsonRoleModels(provider.role_models_json);
    if (roleModels.default) {
      const exists = models.find(m => m.value === roleModels.default || m.upstreamModelId === roleModels.default);
      if (!exists) {
        models.unshift({
          value: roleModels.default,
          label: roleModels.default,
          upstreamModelId: roleModels.default,
        });
      }
    }

    const envOverrides = safeParseJson(provider.env_overrides_json);
    const anthropicModel = envOverrides.ANTHROPIC_MODEL;
    if (anthropicModel && typeof anthropicModel === 'string' && anthropicModel !== '') {
      const exists = models.find(m => m.value === anthropicModel);
      if (!exists) {
        models.unshift({
          value: anthropicModel,
          label: anthropicModel,
          upstreamModelId: anthropicModel,
        });
      }
    }

    if (models.length > 0) {
      groups.push({
        provider_id: provider.id,
        provider_name: provider.name,
        sdkProxyOnly,
        models,
      });
    }
  }

  return groups;
}

// ── Internal Helpers ───────────────────────────────────────────────

function mergeEnvOverrides(
  presetEnv: Record<string, string>,
  inputEnvJson: string | undefined,
  authStyle: string,
  apiKey: string | undefined,
): string {
  let merged = { ...presetEnv };

  if (inputEnvJson) {
    const inputEnv = safeParseJsonStringValues(inputEnvJson);
    merged = { ...merged, ...inputEnv };
  }

  if (apiKey && authStyle === 'auth_token') {
    merged.ANTHROPIC_AUTH_TOKEN = apiKey;
  } else if (apiKey) {
    merged.ANTHROPIC_API_KEY = apiKey;
  }

  return JSON.stringify(merged);
}

function seedDefaultModels(providerId: string, models: Array<{ modelId: string; upstreamModelId?: string; displayName: string }>): void {
  const { upsertProviderModel } = require('./db');
  for (let i = 0; i < models.length; i++) {
    const m = models[i];
    upsertProviderModel({
      provider_id: providerId,
      model_id: m.modelId,
      upstream_model_id: m.upstreamModelId || '',
      display_name: m.displayName,
      sort_order: i,
    });
  }
}

function safeParseJson(json: string | undefined | null): Record<string, unknown> {
  if (!json) return {};
  try {
    const parsed = JSON.parse(json);
    if (typeof parsed === 'object' && parsed !== null) return parsed;
  } catch { /* ignore */ }
  return {};
}

function safeParseJsonStringValues(json: string | undefined | null): Record<string, string> {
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