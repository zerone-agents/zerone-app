import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';

/**
 * Stable, non-sensitive configuration digest. Credentials/API keys, headers and
 * provider options are deliberately excluded so rotation never persists any
 * credential material (even in a derived form) and never silently changes the
 * bound endpoint/model/prompt/tool contract. Changing the endpoint, protocol,
 * model catalog or expert prompt/tool restrictions changes the digest.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) return 'null';
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter(key => record[key] !== undefined).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? null;
  try { return JSON.parse(value); } catch { return value; }
}

export interface ProviderBindingDigestInput {
  providerId: string | null | undefined;
}

export function computeProviderBindingDigest(db: Database.Database, providerId: string | null | undefined): string | null {
  const id = providerId || '';
  if (!id) return null;
  const provider = db.prepare(`SELECT protocol, base_url, preset_key, is_builtin, role_models_json, api_key
    FROM api_providers WHERE id=?`).get(id) as {
    protocol?: string | null; base_url?: string | null; preset_key?: string | null;
    is_builtin?: number | null; role_models_json?: string | null; api_key?: string | null;
  } | undefined;
  if (!provider) return null;
  let models: Array<{ modelId: string; enabled: number; capabilities: unknown; variants: unknown }> = [];
  try {
    const rows = db.prepare(`SELECT model_id, enabled, capabilities_json, variants_json
      FROM provider_models WHERE provider_id=? ORDER BY model_id`).all(id) as Array<{
        model_id: string; enabled: number; capabilities_json?: string; variants_json?: string;
      }>;
    models = rows.map(row => ({
      modelId: row.model_id,
      enabled: Number(row.enabled ?? 1),
      capabilities: parseJson(row.capabilities_json),
      variants: parseJson(row.variants_json),
    }));
  } catch { /* old DB without provider_models: role_models_json still binds */ }
  return digest({
    version: 1,
    providerId: id,
    protocol: provider.protocol ?? '',
    baseUrl: provider.base_url ?? '',
    presetKey: provider.preset_key ?? '',
    isBuiltin: Number(provider.is_builtin ?? 0),
    roleModels: parseJson(provider.role_models_json),
    models,
    // Presence only: key rotation stays allowed without storing/hashing secret material.
    hasApiKey: !!provider.api_key,
  });
}

export function computeAgentBindingDigest(db: Database.Database, agentId: string | null | undefined): string | null {
  const id = agentId || '';
  if (!id) return null;
  const row = db.prepare('SELECT config_json FROM agent_configs WHERE agent_id=?').get(id) as { config_json: string } | undefined;
  if (!row) return null;
  let config: unknown;
  try { config = JSON.parse(row.config_json); } catch { return null; }
  if (!config || typeof config !== 'object') return null;
  let skills: Array<{ skillName: string; enabled: number }> = [];
  try {
    const rows = db.prepare(`SELECT skill_name, enabled FROM agent_skills
      WHERE agent_id=? ORDER BY skill_name`).all(id) as Array<{ skill_name: string; enabled: number }>;
    skills = rows.map(item => ({ skillName: item.skill_name, enabled: Number(item.enabled ?? 1) }));
  } catch { /* old DB without agent_skills: config digest still binds */ }
  return digest({ version: 1, agentId: id, config, skills });
}
