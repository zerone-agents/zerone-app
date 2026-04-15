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
}

// ── Vendor preset definition ────────────────────────────────────

export interface PresetField {
  key: string;
  label: string;
  labelZh: string;
  type: 'text' | 'password' | 'select';
  placeholder?: string;
  placeholderZh?: string;
  required?: boolean;
  secret?: boolean;
  options?: { label: string; value: string }[];
}

export interface VendorPreset {
  /** Unique preset key (used as lookup key) */
  key: string;
  /** Display name */
  name: string;
  /** Description */
  description: string;
  /** Chinese description */
  descriptionZh: string;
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
  /** SDK proxy only (no direct Messages API access) */
  /** Built-in provider (free tier, locked API key) */
  builtin?: boolean;
  /** Locked API key for built-in providers */
  lockedApiKey?: string;
}

// ── Vendor presets ──────────────────────────────────────────────

export const VENDOR_PRESETS: VendorPreset[] = [
  // ── Yi-One Working Plan (built-in free) ──
  {
    key: 'yione-working-plan',
    name: 'Yi-One Working Plan',
    description: 'Yi-One Working Plan — free (built-in)',
    descriptionZh: 'Yi-One Working Plan — 限免（内置）',
    protocol: 'anthropic',
    authStyle: 'api_key',
    baseUrl: 'https://coding.dashscope.aliyuncs.com/apps/anthropic',
    defaultModels: [
      { modelId: 'kimi-k2.5', displayName: 'Kimi-K2.5' },
      { modelId: 'glm-5', displayName: 'GLM-5' },
      { modelId: 'qwen3.6-plus', displayName: 'Qwen3.6-Plus' },
    ],
    fields: [],
    iconKey: 'anthropic',
    builtin: true,
    lockedApiKey: 'sk-sp-8544739171de4ad9afb61fc0192762d4',
  },

  // ── Anthropic Compatible (generic) ──
  {
    key: 'anthropic-thirdparty',
    name: 'Anthropic Compatible API',
    description: 'Anthropic-compatible API — provide URL and Key',
    descriptionZh: 'Anthropic 兼容 API — 填写地址和密钥',
    protocol: 'anthropic',
    authStyle: 'api_key',
    baseUrl: '',
    defaultModels: [],
    fields: [
      { key: 'name', label: 'Name', labelZh: '名称', type: 'text', required: true },
      { key: 'base_url', label: 'Base URL', labelZh: '基础 URL', type: 'text', placeholder: 'https://api.example.com', placeholderZh: 'https://api.example.com' },
      { key: 'api_key', label: 'API Key', labelZh: 'API 密钥', type: 'password', required: true, secret: true },
    ],
    iconKey: 'anthropic',
  },

  // ── Zhipu GLM (China) ──
  {
    key: 'glm-cn',
    name: 'GLM (CN)',
    description: 'Zhipu GLM Code Plan — China region',
    descriptionZh: '智谱 GLM 编程套餐 — 中国区',
    protocol: 'anthropic',
    authStyle: 'api_key',
    baseUrl: 'https://open.bigmodel.cn/api/anthropic',
    defaultModels: [
      { modelId: 'sonnet', displayName: 'GLM-4.7' },
      { modelId: 'opus', displayName: 'GLM-5' },
      { modelId: 'haiku', displayName: 'GLM-4.5-Air' },
      { modelId: 'GLM-5-Turbo', displayName: 'GLM-5-Turbo' },
      { modelId: 'GLM-5.1', displayName: 'GLM-5.1' },
    ],
    fields: [
      { key: 'name', label: 'Name', labelZh: '名称', type: 'text', required: false },
      { key: 'api_key', label: 'API Key', labelZh: 'API 密钥', type: 'password', required: true, secret: true },
    ],
    iconKey: 'zhipu',
  },

  // ── Aliyun Bailian ──
  {
    key: 'bailian',
    name: 'Aliyun Bailian',
    description: 'Aliyun Bailian Coding Plan — Qwen, GLM, Kimi, MiniMax',
    descriptionZh: '阿里云百炼 Coding Plan — 通义千问、GLM、Kimi、MiniMax',
    protocol: 'anthropic',
    authStyle: 'api_key',
    baseUrl: 'https://coding.dashscope.aliyuncs.com/apps/anthropic',
    defaultModels: [
      { modelId: 'qwen3.5-plus', displayName: 'Qwen 3.5 Plus' },
      { modelId: 'qwen3-coder-next', displayName: 'Qwen 3 Coder Next' },
      { modelId: 'qwen3-coder-plus', displayName: 'Qwen 3 Coder Plus' },
      { modelId: 'kimi-k2.5', displayName: 'Kimi K2.5' },
      { modelId: 'glm-5', displayName: 'GLM-5' },
      { modelId: 'glm-4.7', displayName: 'GLM-4.7' },
      { modelId: 'MiniMax-M2.5', displayName: 'MiniMax-M2.5' },
    ],
    fields: [
      { key: 'name', label: 'Name', labelZh: '名称', type: 'text', required: false },
      { key: 'api_key', label: 'API Key', labelZh: 'API 密钥', type: 'password', required: true, secret: true },
    ],
    iconKey: 'bailian',
  },

  // ── OpenAI Compatible (generic) ──
  {
    key: 'openai-thirdparty',
    name: 'OpenAI Compatible API',
    description: 'OpenAI-compatible API — provide URL and Key',
    descriptionZh: 'OpenAI 兼容 API — 填写地址和密钥',
    protocol: 'openai',
    authStyle: 'auth_token',
    baseUrl: '',
    defaultModels: [],
    fields: [
      { key: 'name', label: 'Name', labelZh: '名称', type: 'text', required: true },
      { key: 'base_url', label: 'Base URL', labelZh: '基础 URL', type: 'text', placeholder: 'https://api.openai.com/v1', placeholderZh: 'https://api.openai.com/v1' },
      { key: 'api_key', label: 'API Key', labelZh: 'API 密钥', type: 'password', required: true, secret: true },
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
