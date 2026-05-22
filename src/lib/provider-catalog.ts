/**
 * Provider Catalog — vendor presets, protocol definitions, and default model catalogs.
 *
 * This is the single source of truth for:
 * - Which protocol a vendor uses (anthropic, bedrock, vertex, etc.)
 * - Default model catalogs (role → upstream model id mapping)
 * - Auth key injection style (API Key vs Auth Token)
 */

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

// ── Vendor presets ──────────────────────────────────────────────

export const VENDOR_PRESETS: VendorPreset[] = [
  {
    key: 'yione-vllm',
    name: 'Yi-One vLLM',
    descriptionKey: 'provider.preset.yione-vllm.description',
    protocol: 'openai',
    authStyle: 'auth_token',
    baseUrl: 'https://vllm.yioneai.cn:18443/v1',
    defaultModels: [
      { modelId: 'gemma-4-31b-it', displayName: 'Gemma4-31B', contextWindow: 256000 },
    ],
    fields: [],
    iconKey: 'anthropic',
    builtin: true,
    lockedApiKey: '',
  },

  // ── Yi-One Working Plan (built-in free) ──
  {
    key: 'yione-working-plan',
    name: 'Yi-One Working Plan',
    descriptionKey: 'provider.preset.yione-working-plan.description',
    protocol: 'anthropic',
    authStyle: 'api_key',
    baseUrl: 'https://coding.dashscope.aliyuncs.com/apps/anthropic',
    defaultModels: [
      { modelId: 'kimi-k2.5', displayName: 'Kimi-K2.5', contextWindow: 256000 },
      { modelId: 'glm-5', displayName: 'GLM-5', contextWindow: 200000 },
      { modelId: 'qwen3.6-plus', displayName: 'Qwen3.6-Plus', contextWindow: 1000000 },
    ],
    fields: [],
    iconKey: 'anthropic',
    builtin: true,
    lockedApiKey: 'sk-sp-8544739171de4ad9afb61fc0192762d4',
  },

  {
    key: 'tokendance',
    name: 'TokenDance',
    descriptionKey: 'provider.preset.tokendance.description',
    protocol: 'openai',
    authStyle: 'auth_token',
    baseUrl: 'https://tokendance.space/gateway/v1',
    defaultModels: [
      { modelId: 'deepseek-v4-flash', displayName: 'Deepseek-V4-Flash', contextWindow: 1000000 },
      { modelId: 'deepseek-v4-pro', displayName: 'Deepseek-V4-Pro', contextWindow: 1000000 },
    ],
    fields: [],
    iconKey: 'anthropic',
    builtin: true,
    lockedApiKey: 'sk-33f15f5ff57dea22ac08d01f992041b9115d4974939c17f4',
  },

  {
    key: 'xiaomi-mimo',
    name: 'Xiaomi MIMO',
    descriptionKey: 'provider.preset.xiaomi-mimo.description',
    protocol: 'openai',
    authStyle: 'auth_token',
    baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1',
    defaultModels: [
      { modelId: 'mimo-v2.5', displayName: 'MiMo-V2.5', contextWindow: 1000000 },
      { modelId: 'mimo-v2.5-pro', displayName: 'MiMo-V2.5-Pro', contextWindow: 1000000 },
    ],
    fields: [
      { key: 'api_key', labelKey: 'provider.field.api_key', type: 'password', required: false, secret: true },
    ],
    iconKey: 'xiaomi',
  },

  {
    key: 'yijiayun',
    name: '易嘉云',
    descriptionKey: 'provider.preset.yijiayun.description',
    protocol: 'openai',
    authStyle: 'auth_token',
    baseUrl: 'https://model.yijiayun.com/v1',
    defaultModels: [
      { modelId: 'deepseek-v4-flash', displayName: 'Deepseek-V4-Flash', contextWindow: 1000000 },
      { modelId: 'deepseek-v4-pro', displayName: 'Deepseek-V4-Pro', contextWindow: 1000000 },
      { modelId: 'qwen3.5-plus', displayName: 'Qwen3.5-Plus', contextWindow: 1000000 },
    ],
    fields: [
      { key: 'api_key', labelKey: 'provider.field.api_key', type: 'password', required: false, secret: true },
    ],
    iconKey: 'openai',
  },

  {
    key: 'glm-cn',
    name: 'GLM Coding Plan',
    descriptionKey: 'provider.preset.glm-cn.description',
    protocol: 'anthropic',
    authStyle: 'api_key',
    baseUrl: 'https://open.bigmodel.cn/api/anthropic',
    defaultModels: [
      { modelId: 'GLM-4.7', displayName: 'GLM-4.7', contextWindow: 200000 },
      { modelId: 'GLM-5', displayName: 'GLM-5', contextWindow: 200000 },
      { modelId: 'GLM-5-Turbo', displayName: 'GLM-5-Turbo', contextWindow: 200000 },
      { modelId: 'GLM-5V-Turbo', displayName: 'GLM-5V-Turbo', contextWindow: 200000 },
      { modelId: 'GLM-5.1', displayName: 'GLM-5.1', contextWindow: 200000 },
    ],
    fields: [
      { key: 'api_key', labelKey: 'provider.field.api_key', type: 'password', required: false, secret: true },
    ],
    iconKey: 'zhipu',
  },

  {
    key: 'kimi-cn',
    name: 'Kimi Code',
    descriptionKey: 'provider.preset.kimi-cn.description',
    protocol: 'anthropic',
    authStyle: 'api_key',
    baseUrl: 'https://api.kimi.com/coding',
    defaultModels: [
      { modelId: 'kimi-for-coding', displayName: 'Kimi-K2.6', contextWindow: 256000 },
    ],
    fields: [
      { key: 'api_key', labelKey: 'provider.field.api_key', type: 'password', required: false, secret: true },
    ],
    iconKey: 'kimi',
  },

  {
    key: 'bailian',
    name: 'Aliyun Bailian ',
    descriptionKey: 'provider.preset.bailian.description',
    protocol: 'anthropic',
    authStyle: 'api_key',
    baseUrl: 'https://coding.dashscope.aliyuncs.com/apps/anthropic',
    defaultModels: [
      { modelId: 'qwen3.6-plus', displayName: 'Qwen 3.6 Plus', contextWindow: 1000000 },
      { modelId: 'qwen3.5-plus', displayName: 'Qwen 3.5 Plus', contextWindow: 1000000 },
      { modelId: 'qwen3-coder-next', displayName: 'Qwen 3 Coder Next', contextWindow: 200000 },
      { modelId: 'qwen3-coder-plus', displayName: 'Qwen 3 Coder Plus', contextWindow: 200000 },
      { modelId: 'kimi-k2.5', displayName: 'Kimi K2.5', contextWindow: 200000 },
      { modelId: 'glm-5', displayName: 'GLM-5', contextWindow: 200000 },
      { modelId: 'glm-4.7', displayName: 'GLM-4.7', contextWindow: 200000 },
      { modelId: 'MiniMax-M2.5', displayName: 'MiniMax-M2.5', contextWindow: 200000 },
    ],
    fields: [
      { key: 'api_key', labelKey: 'provider.field.api_key', type: 'password', required: false, secret: true },
    ],
    iconKey: 'bailian',
  },

  {
    key: 'anthropic-thirdparty',
    name: 'Anthropic Compatible API',
    descriptionKey: 'provider.preset.anthropic-thirdparty.description',
    protocol: 'anthropic',
    authStyle: 'api_key',
    baseUrl: '',
    defaultModels: [],
    fields: [
      { key: 'name', labelKey: 'provider.field.name', type: 'text', required: true },
      { key: 'base_url', labelKey: 'provider.field.base_url', type: 'text', required: true },
      { key: 'api_key', labelKey: 'provider.field.api_key', type: 'password', required: false, secret: true },
    ],
    iconKey: 'anthropic',
  },

  {
    key: 'openai-thirdparty',
    name: 'OpenAI Compatible API (Beta)',
    descriptionKey: 'provider.preset.openai-thirdparty.description',
    protocol: 'openai',
    authStyle: 'auth_token',
    baseUrl: '',
    defaultModels: [],
    fields: [
      { key: 'name', labelKey: 'provider.field.name', type: 'text', required: true },
      { key: 'base_url', labelKey: 'provider.field.base_url', type: 'text', required: true },
      { key: 'api_key', labelKey: 'provider.field.api_key', type: 'password', required: false, secret: true },
    ],
    iconKey: 'openai',
  },
];

// ── Lookup helpers ──────────────────────────────────────────────

/** Get a preset by key. */
export function getPreset(key: string): VendorPreset | undefined {
  return VENDOR_PRESETS.find(p => p.key === key);
}

export function getDefaultModelsForProvider(presetKey?: string | null): CatalogModel[] {
  if (!presetKey) return [];
  const preset = getPreset(presetKey);
  return preset?.defaultModels ?? [];
}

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
