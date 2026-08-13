/**
 * Provider Catalog — vendor preset types and pure helpers.
 *
 * Client-safe: no DB or Node-only imports here.
 * DB-backed preset lookups live in `./provider-catalog-sync` (server-only).
 */

// ── Protocol types ──────────────────────────────────────────────

export type Protocol =
  | 'anthropic'
  | 'openai';

export type AuthStyle =
  | 'api_key'
  | 'auth_token';

export interface CatalogModel {
  modelId: string;
  selectionId?: string;
  displayName: string;
  modelType?: 'llm' | 'vlm' | 'embedding' | 'ocr';
  contextWindow?: number;
  /** Reasoning effort levels supported by this model. Omitted when unsupported. */
  efforts?: string[];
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
  key: string;
  name: string;
  descriptionKey: string;
  protocol: Protocol;
  authStyle: AuthStyle;
  baseUrl: string;
  defaultModels: CatalogModel[];
  fields: PresetField[];
  iconKey: string;
  builtin?: boolean;
  lockedApiKey?: string;
}

// ── Pure helpers ────────────────────────────────────────────────

/**
 * Derive an icon key from a provider's display name.
 * Use `preset.iconKey` directly when you have preset data;
 * this is a name-based fallback for connected providers.
 */
export function getIconKeyForProvider(name: string): string {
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
