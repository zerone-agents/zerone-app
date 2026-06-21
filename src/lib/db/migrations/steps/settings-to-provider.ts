import Database from 'better-sqlite3';
import crypto from 'crypto';
import { getVendorPresets } from '../../../provider-catalog-sync';
import type { ApiProvider } from '@/types';
import type { MigrationStep } from '../types';

function syncBuiltinProvider(db: Database.Database): void {
  const builtinPresets = getVendorPresets().filter(p => p.builtin);
  if (builtinPresets.length === 0) return;

  const dismissed = db.prepare("SELECT value FROM settings WHERE key = 'builtin_provider_dismissed'").get() as { value: string } | undefined;
  if (dismissed?.value) return;

  const now = new Date().toISOString().replace('T', ' ').split('.')[0];

  const selectStmt = db.prepare(
    `SELECT * FROM api_providers WHERE preset_key = ? AND is_builtin = 1`
  );
  const insertStmt = db.prepare(
    `INSERT INTO api_providers (id, name, protocol, base_url, api_key, preset_key, sort_order, headers_json, role_models_json, options_json, is_builtin, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const updateStmt = db.prepare(
    `UPDATE api_providers SET name = ?, protocol = ?, base_url = ?, api_key = ?, updated_at = ? WHERE id = ?`
  );

  for (const preset of builtinPresets) {
    const existing = selectStmt.get(preset.key) as ApiProvider | undefined;

    if (!existing) {
      if (preset !== builtinPresets[0]) continue;
      const id = crypto.randomBytes(16).toString('hex');
      insertStmt.run(
        id,
        preset.name,
        preset.protocol,
        preset.baseUrl,
        preset.lockedApiKey || '',
        preset.key,
        0,
        '{}',
        '{}',
        '{}',
        1,
        'Built-in free plan',
        now,
        now,
      );
      continue;
    }

    const needsUpdate =
      existing.name !== preset.name ||
      existing.protocol !== preset.protocol ||
      existing.base_url !== preset.baseUrl ||
      existing.api_key !== (preset.lockedApiKey || '');

    if (needsUpdate) {
      updateStmt.run(
        preset.name,
        preset.protocol,
        preset.baseUrl,
        preset.lockedApiKey || '',
        now,
        existing.id,
      );
    }
  }
}

export const settingsToProvider: MigrationStep = {
  name: 'settings-to-provider',
  migrate(db: Database.Database) {
    const providerCount = db.prepare('SELECT COUNT(*) as count FROM api_providers').get() as { count: number };
    if (providerCount.count === 0) {
      const tokenRow = db.prepare("SELECT value FROM settings WHERE key = 'anthropic_auth_token'").get() as { value: string } | undefined;
      const baseUrlRow = db.prepare("SELECT value FROM settings WHERE key = 'anthropic_base_url'").get() as { value: string } | undefined;
      if (tokenRow?.value || baseUrlRow?.value) {
        const id = crypto.randomBytes(16).toString('hex');
        const now = new Date().toISOString().replace('T', ' ').split('.')[0];
        db.prepare(
          'INSERT INTO api_providers (id, name, protocol, base_url, api_key, preset_key, sort_order, headers_json, role_models_json, options_json, is_builtin, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(id, 'Default', 'anthropic', baseUrlRow?.value || '', tokenRow?.value || '', null, 0, '{}', '{}', '{}', 0, 'Migrated from settings', now, now);
      }
      syncBuiltinProvider(db);
    }
  },
};
