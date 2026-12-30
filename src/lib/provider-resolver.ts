/**
 * Provider Resolver — unified provider/model resolution for all consumers.
 *
 * Every entry point (chat, bridge, onboarding, check-in, media plan) calls
 * this module instead of doing its own provider resolution. This guarantees
 * the same provider+model+protocol+env for the same inputs everywhere.
 */

import type { ApiProvider } from '@/types';
import {
  type Protocol,
  type AuthStyle,
  type CatalogModel,
} from './provider-catalog';
import {
  getDefaultModelsForProvider,
  getPreset,
  getVendorPresets,
} from './provider-catalog-sync';
import {
  getProvider,
  getProviders as getAllProviders,
  ensureProviderExists,
} from './provider-service';
import {
  getDefaultProviderId,
  getSetting,
  setSetting,
  getModelsForProvider,
} from './db';


// ── Resolution result ───────────────────────────────────────────

export interface ResolvedProvider {
  /** The DB provider record */
  provider: ApiProvider | undefined;
  /** Wire protocol */
  protocol: Protocol;
  /** SDK apiType for open-agent-sdk */
  apiType: 'anthropic-messages' | 'openai-completions';
  /** Auth style */
  authStyle: AuthStyle;
  /** Resolved model ID (internal/UI model ID) */
  model: string | undefined;
  /** Upstream model ID (what actually gets sent to the API — may differ from model) */
  upstreamModel: string | undefined;
  /** Display name for the model */
  modelDisplayName: string | undefined;
  /** Whether the provider has usable credentials */
  hasCredentials: boolean;
  /** Available models for this provider */
  availableModels: CatalogModel[];
}

// ── Public API ──────────────────────────────────────────────────

export interface ResolveOptions {
  /** Explicit provider ID from request (highest priority) */
  providerId?: string;
  /** Session's stored provider ID */
  sessionProviderId?: string;
  /** Requested model */
  model?: string;
  /** Session's stored model */
  sessionModel?: string;
  /** Use case — affects which role model to pick */
  useCase?: 'default' | 'reasoning' | 'small';
  /** If true, returns undefined if no match found (no fallback to DB first) */
  skipFallback?: boolean;
  /** Keep an invalid global-default selection intact for callers that validate it themselves. */
  preserveInvalidGlobalDefault?: boolean;
}

/**
 * Resolve a provider + model for any consumer.
 *
 * Priority chain (same everywhere):
 * 1. Explicit providerId in request
 * 2. Session's provider_id
 * 3. Global default_provider_id
 * 4. First available provider in DB (fallback if no default/stored match)
 */
export function resolveProvider(opts: ResolveOptions = {}): ResolvedProvider {
  // Ensure we have at least one provider in the DB (e.g. if everything was deleted)
  // Skip this side-effect if we're in read-only/no-fallback mode
  if (!opts.skipFallback) {
    ensureProviderExists();
  }

  const effectiveProviderId = opts.providerId || opts.sessionProviderId || '';

  let provider: ApiProvider | undefined;

  if (effectiveProviderId) {
    provider = getProvider(effectiveProviderId);
    if (!provider) {
      const defaultId = getDefaultProviderId();
      if (defaultId) provider = getProvider(defaultId);
    }
  } else {
    const defaultId = getDefaultProviderId();
    if (defaultId) provider = getProvider(defaultId);
  }

  // Final fallback: if still no provider (e.g. invalid ID or no default set),
  // just pick the first one from the DB so we have SOMETHING to work with.
  if (!provider && !opts.skipFallback) {
    const providers = getAllProviders();
    provider = providers[0];
  }

  return buildResolution(provider, opts);
}

/**
 * Resolve provider for the Agent runtime.
 * Uses the same resolution chain as resolveProvider.
 */
export function resolveForAgentRuntime(
  explicitProvider?: ApiProvider,
  opts: ResolveOptions = {},
): ResolvedProvider {
  if (explicitProvider) {
    return buildResolution(explicitProvider, opts);
  }
  return resolveProvider(opts);
}

// ── Internal helpers ────────────────────────────────────────────

function buildResolution(
  provider: ApiProvider | undefined,
  opts: ResolveOptions,
): ResolvedProvider {
  if (!provider) {
    const requestedModel = opts.model || opts.sessionModel || undefined;
    return {
      provider: undefined,
      protocol: 'anthropic',
      apiType: 'anthropic-messages',
      authStyle: 'api_key',
      model: requestedModel,
      upstreamModel: requestedModel,
      modelDisplayName: undefined,
      hasCredentials: false,
      availableModels: [],
    };
  }

  const protocol = provider.protocol as Protocol;
  const authStyle = inferAuthStyleFromProvider(provider);

  // Match the UI catalog: preserve selections sharing a wire model ID and
  // use DB rows only for custom models absent from the remote catalog.
  let availableModels: CatalogModel[];
  if (provider.is_builtin) {
    const builtinPreset = getVendorPresets().find(p => p.key === provider.preset_key);
    availableModels = builtinPreset?.defaultModels ?? [];
  } else {
    availableModels = getDefaultModelsForProvider(provider.preset_key);
  }
  const selectionIds = new Set<string>();
  availableModels = availableModels.filter((model) => {
    const selectionId = model.selectionId || model.modelId;
    if (selectionIds.has(selectionId)) return false;
    selectionIds.add(selectionId);
    return true;
  }).map((model) => ({ ...model, selectionId: model.selectionId || model.modelId }));
  try {
    const dbModels = getModelsForProvider(provider.id);
    if (dbModels.length > 0) {
      // Legacy DB rows are unique by modelId and cannot represent variants.
      const dbCatalog: CatalogModel[] = dbModels.map(m => {
        let ctx: number | undefined;
        try {
          const caps = JSON.parse(m.capabilities_json || '{}');
          if (caps && typeof caps.contextWindow === 'number') ctx = caps.contextWindow;
        } catch { /* ignore */ }
        return {
          modelId: m.model_id,
          selectionId: m.model_id,
          displayName: m.display_name || m.model_id,
          contextWindow: ctx,
        };
      });
      const catalogIds = new Set(availableModels.map(m => m.modelId));
      availableModels = [...availableModels, ...dbCatalog.filter(m => !catalogIds.has(m.modelId))];
    }
  } catch { /* provider_models table may not exist in old DBs */ }

  // Read global default model — only use it if it belongs to THIS provider
  const globalDefaultModel = getSetting('global_default_model') || undefined;
  const globalDefaultSelectionId = getSetting('global_default_model_selection_id') || undefined;
  const globalDefaultProvider = getSetting('global_default_model_provider') || undefined;
  let applicableGlobalDefault: string | undefined;
  if (globalDefaultModel && globalDefaultProvider === provider.id) {
    const selected = globalDefaultSelectionId
      ? availableModels.find(candidate => (
        (candidate.selectionId || candidate.modelId) === globalDefaultSelectionId
        && candidate.modelId === globalDefaultModel
      ))
      : undefined;
    if (selected) {
      applicableGlobalDefault = selected.modelId;
    } else if (!opts.preserveInvalidGlobalDefault) {
      setSetting('global_default_model', '');
      setSetting('global_default_model_selection_id', '');
      setSetting('global_default_model_provider', '');
    }
  }

  // Resolve model — priority:
  //   1. Explicit request model (opts.model)
  //   2. Session's stored model (opts.sessionModel)
  //   3. Global default model (only if it belongs to this provider)
  //   4. First available model from catalog/DB
  const requestedModel = opts.model || opts.sessionModel || applicableGlobalDefault;
  let model = requestedModel;
  let upstreamModel: string | undefined;
  let modelDisplayName: string | undefined;


  // If no explicit model, use first available model
  if (!model && availableModels.length > 0) {
    model = availableModels[0].modelId;
  }

  // Validate model against catalog — fall back if requested model is unavailable
  if (model && availableModels.length > 0 && !availableModels.some(m => m.modelId === model)) {
    model = availableModels[0].modelId;
  }

  // Find display name from catalog
  if (model && availableModels.length > 0) {
    const catalogEntry = availableModels.find(m => m.modelId === model);
    if (catalogEntry) {
      modelDisplayName = catalogEntry.displayName;
    }
  }
  // modelId is used directly for API calls (no upstream mapping)
  if (!upstreamModel && model) {
    upstreamModel = model;
  }


  // Has credentials?
  const hasCredentials = !!(provider.api_key);

  // Determine apiType for open-agent-sdk based on protocol
  const apiType: 'anthropic-messages' | 'openai-completions' = protocol === 'openai' ? 'openai-completions' : 'anthropic-messages';

  return {
    provider,
    protocol,
    apiType,
    authStyle,
    model,
    upstreamModel,
    modelDisplayName,
    availableModels,
    hasCredentials,
  };
}

function inferAuthStyleFromProvider(provider: ApiProvider): AuthStyle {
  if (provider.preset_key) {
    const preset = getPreset(provider.preset_key);
    if (preset) return preset.authStyle;
  }
  if ((provider.protocol as Protocol) === 'openai') return 'auth_token';
  return 'api_key';
}

// ApiProvider now includes protocol, headers_json, role_models_json
