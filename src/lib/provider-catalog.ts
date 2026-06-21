/**
 * Provider Catalog — vendor presets, protocol definitions, and default model catalogs.
 *
 * This is the single source of truth for:
 * - Which protocol a vendor uses (anthropic, bedrock, vertex, etc.)
 * - Default model catalogs (role → upstream model id mapping)
 * - Auth key injection style (API Key vs Auth Token)
 */

import { getPreset } from './provider-catalog-sync';

// ── Protocol types ──────────────────────────────────────────────

/**
 * Protocol describes how to talk to a provider's API.
 * This determines which SDK client to instantiate.
 */
export type Protocol =
  | 'anthropic'           // Native Anthropic API (official + third-party compatible)
  | 'openai';             // OpenAI-compatible API (future use)

/**
 * How the provider authenticates: which header style to use.
 */
export type AuthStyle =
  | 'api_key'             // X-Api-Key header
  | 'auth_token'          // Authorization: Bearer header

/**
 * A model entry in the catalog.
 */
export interface CatalogModel {
  /** Model ID (used for both UI display and API calls) */
  modelId: string;
  /** Display name for UI */
  displayName: string;
  /** Context window size in tokens (defaults to 200000 if omitted) */
  contextWindow?: number;
}

// ── Vendor preset definition ────────────────────────────────────

export interface PresetField {
  key: string;
  labelKey: string;
  type: 'text' | 'password' | 'select';
  placeholderKey?: string;
  required?: boolean;
  secret?: boolean;
  options?: { label: string; value: string }[];
}

export interface VendorPreset {
  /** Unique preset key (used as lookup key) */
  key: string;
  /** Display name */
  name: string;
  /** i18n key for description */
  descriptionKey: string;
  /** Wire protocol */
  protocol: Protocol;
  /** Auth style */
  authStyle: AuthStyle;
  /** Base URL (optional for custom providers) */
  baseUrl: string;
  /** Default models to seed when creating from this preset */
  defaultModels: CatalogModel[];
  /** Which fields the quick-connect form shows */
  fields: PresetField[];
  /** Icon key for UI */
  iconKey: string;
  /** Built-in provider (free tier, locked API key) */
  builtin?: boolean;
  /** Locked API key for built-in providers */
  lockedApiKey?: string;
}

// ── Re-exported lookup helpers (backed by synced cache) ─────────

export {
  getVendorPresets,
  getPreset,
  getDefaultModelsForProvider,
  clearProviderCatalogCache,
} from './provider-catalog-sync';

export function getIconKeyForProvider(presetKey: string | null | undefined, name: string): string {
  if (presetKey) {
    const preset = getPreset(presetKey);
    if (preset) return preset.iconKey;
  }
  const lower = name.toLowerCase();
  if (lower.includes('anthropic')) return 'anthropic';
  if (lower.includes('glm') || lower.includes('zhipu')) return 'zhipu';
  if (lower.includes('kimi')) return 'kimi';
  if (lower.includes('minimax')) return 'minimax';
  if (lower.includes('bedrock') || lower.includes('aws')) return 'aws';
  if (lower.includes('vertex') || lower.includes('google')) return 'google';
  if (lower.includes('volcengine')) return 'volcengine';
  if (lower.includes('bailian') || lower.includes('aliyun')) return 'bailian';
  if (lower.includes('xiaomi') || lower.includes('mimo')) return 'xiaomi';
  if (lower.includes('openai')) return 'openai';
  return 'default';
}
