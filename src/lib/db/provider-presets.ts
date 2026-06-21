import crypto from 'crypto';
import { getDb } from './connection';
import type { CatalogModel, PresetField, Protocol, AuthStyle } from '@/lib/provider-catalog';

export interface DbProviderPreset {
  key: string;
  name: string;
  description: string;
  description_en: string;
  protocol: Protocol;
  auth_style: AuthStyle;
  base_url: string;
  default_models_json: string;
  fields_json: string;
  icon_key: string;
  builtin: number;
  locked_api_key: string;
  created_at: string | null;
  updated_at: string | null;
  synced_at: string;
}

export function getAllProviderPresets(): DbProviderPreset[] {
  const db = getDb();
  return db.prepare('SELECT * FROM provider_presets ORDER BY builtin DESC, name ASC').all() as DbProviderPreset[];
}

export function getProviderPreset(key: string): DbProviderPreset | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM provider_presets WHERE key = ?').get(key) as DbProviderPreset | undefined;
}

export function clearProviderPresets(): void {
  const db = getDb();
  db.prepare('DELETE FROM provider_presets').run();
}

export function upsertProviderPreset(data: {
  key: string;
  name: string;
  description?: string;
  description_en?: string;
  protocol: Protocol;
  auth_style: AuthStyle;
  base_url?: string;
  default_models_json?: string;
  fields_json?: string;
  icon_key?: string;
  builtin?: number;
  locked_api_key?: string;
  created_at?: string;
  updated_at?: string;
  synced_at: string;
}): void {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  db.prepare(
    `INSERT INTO provider_presets (key, name, description, description_en, protocol, auth_style, base_url, default_models_json, fields_json, icon_key, builtin, locked_api_key, created_at, updated_at, synced_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       name = excluded.name,
       description = excluded.description,
       description_en = excluded.description_en,
       protocol = excluded.protocol,
       auth_style = excluded.auth_style,
       base_url = excluded.base_url,
       default_models_json = excluded.default_models_json,
       fields_json = excluded.fields_json,
       icon_key = excluded.icon_key,
       builtin = excluded.builtin,
       locked_api_key = excluded.locked_api_key,
       created_at = excluded.created_at,
       updated_at = excluded.updated_at,
       synced_at = excluded.synced_at`
  ).run(
    data.key,
    data.name,
    data.description || '',
    data.description_en || '',
    data.protocol,
    data.auth_style,
    data.base_url || '',
    data.default_models_json || '[]',
    data.fields_json || '[]',
    data.icon_key || 'default',
    data.builtin ?? 0,
    data.locked_api_key || '',
    data.created_at || null,
    data.updated_at || null,
    data.synced_at
  );
}
