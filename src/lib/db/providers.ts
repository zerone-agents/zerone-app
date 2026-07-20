import crypto from 'crypto';
import { getDb } from './connection';
import { generateProviderId } from './utils';
import { getSetting, setSetting } from './settings';
import type { ApiProvider, CreateProviderRequest, UpdateProviderRequest } from '@/types';

export function getAllProviders(): ApiProvider[] {
  const db = getDb();
  return db.prepare('SELECT * FROM api_providers ORDER BY sort_order ASC, created_at ASC').all() as ApiProvider[];
}

export function getProvider(id: string): ApiProvider | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM api_providers WHERE id = ?').get(id) as ApiProvider | undefined;
}

export function createProvider(data: CreateProviderRequest): ApiProvider {
  const db = getDb();
  const id = generateProviderId(data);
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];

  const maxRow = db.prepare('SELECT MAX(sort_order) as max_order FROM api_providers').get() as { max_order: number | null };
  const sortOrder = data.sort_order ?? (maxRow.max_order ?? -1) + 1;

  db.prepare(
    `INSERT INTO api_providers (id, name, protocol, base_url, api_key, sort_order, headers_json, role_models_json, options_json, preset_key, is_builtin, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    data.name || '',
    data.protocol || '',
    data.base_url || '',
    data.api_key || '',
    sortOrder,
    data.headers_json || '{}',
    data.role_models_json || '{}',
    data.options_json || '{}',
    data.preset_key || null,
    data.is_builtin || 0,
    data.notes || '',
    now,
    now,
  );

  return getProvider(id)!;
}

export function updateProvider(id: string, data: UpdateProviderRequest): ApiProvider | undefined {
  const db = getDb();
  const existing = getProvider(id);
  if (!existing) return undefined;

  if (existing.is_builtin) {
    delete data.api_key;
    delete data.base_url;
  }

  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const name = data.name ?? existing.name;
  const protocol = data.protocol ?? existing.protocol;
  const baseUrl = data.base_url ?? existing.base_url;
  const isMasked = data.api_key != null && data.api_key.includes('•');
  const apiKey = (data.api_key == null || isMasked) ? existing.api_key : data.api_key;
  const headersJson = data.headers_json ?? existing.headers_json;
  const roleModelsJson = data.role_models_json ?? existing.role_models_json;
  const optionsJson = data.options_json ?? existing.options_json;
  const notes = data.notes ?? existing.notes;
  const sortOrder = data.sort_order ?? existing.sort_order;

  db.prepare(
    `UPDATE api_providers SET name = ?, protocol = ?, base_url = ?, api_key = ?,
     headers_json = ?, role_models_json = ?, options_json = ?,
     notes = ?, sort_order = ?, updated_at = ? WHERE id = ?`
  ).run(name, protocol, baseUrl, apiKey, headersJson, roleModelsJson, optionsJson, notes, sortOrder, now, id);

  return getProvider(id);
}

export function deleteProvider(id: string): boolean {
  const db = getDb();
  const result = db.prepare('DELETE FROM api_providers WHERE id = ?').run(id);
  return result.changes > 0;
}

export function getProviderOptions(providerId: string): import('@/types').ProviderOptions {
  if (providerId === '__global__') {
    const defaultModel = getSetting('global_default_model') || undefined;
    const defaultModelSelectionId = getSetting('global_default_model_selection_id') || undefined;
    const defaultModelProvider = getSetting('global_default_model_provider') || undefined;
    return {
      ...(defaultModel ? { default_model: defaultModel } : {}),
      ...(defaultModelSelectionId ? { default_model_selection_id: defaultModelSelectionId } : {}),
      ...(defaultModelProvider ? { default_model_provider: defaultModelProvider } : {}),
    };
  }
  const provider = getProvider(providerId);
  if (!provider) return {};
  try {
    return JSON.parse(provider.options_json || '{}');
  } catch { return {}; }
}

export function setProviderOptions(providerId: string, options: import('@/types').ProviderOptions): void {
  if (providerId === '__global__') {
    if (options.default_model !== undefined) setSetting('global_default_model', options.default_model);
    if (options.default_model_selection_id !== undefined) setSetting('global_default_model_selection_id', options.default_model_selection_id);
    if (options.default_model_provider !== undefined) setSetting('global_default_model_provider', options.default_model_provider);
    if ((options as Record<string, unknown>).legacy_default_provider_id !== undefined) {
      setSetting('default_provider_id', (options as Record<string, unknown>).legacy_default_provider_id as string);
    }
    return;
  }
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare('UPDATE api_providers SET options_json = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(options), now, providerId);
}

export function getModelsForProvider(providerId: string): import('@/types').ProviderModel[] {
  const db = getDb();
  return db.prepare(
    'SELECT * FROM provider_models WHERE provider_id = ? AND enabled = 1 ORDER BY sort_order ASC, created_at ASC'
  ).all(providerId) as import('@/types').ProviderModel[];
}

export function upsertProviderModel(data: {
  provider_id: string;
  model_id: string;
  display_name?: string;
  capabilities_json?: string;
  variants_json?: string;
  sort_order?: number;
  enabled?: number;
}): void {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(
    `INSERT INTO provider_models (id, provider_id, model_id, display_name, capabilities_json, variants_json, sort_order, enabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(provider_id, model_id) DO UPDATE SET
       display_name = excluded.display_name,
       capabilities_json = excluded.capabilities_json,
       variants_json = excluded.variants_json,
       sort_order = excluded.sort_order,
       enabled = excluded.enabled`
  ).run(
    id,
    data.provider_id,
    data.model_id,
    data.display_name || '',
    data.capabilities_json || '{}',
    data.variants_json || '{}',
    data.sort_order ?? 0,
    data.enabled ?? 1,
    now,
  );
}

export function deleteProviderModel(providerId: string, modelId: string): boolean {
  const db = getDb();
  const result = db.prepare('DELETE FROM provider_models WHERE provider_id = ? AND model_id = ?').run(providerId, modelId);
  return result.changes > 0;
}
