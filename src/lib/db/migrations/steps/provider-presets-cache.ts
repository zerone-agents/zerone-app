import type Database from 'better-sqlite3';
import type { MigrationStep } from '../types';

export const providerPresetsCache: MigrationStep = {
  name: 'provider-presets-cache',
  migrate(db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS provider_presets (
        key TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        description_en TEXT NOT NULL DEFAULT '',
        protocol TEXT NOT NULL,
        auth_style TEXT NOT NULL,
        base_url TEXT NOT NULL DEFAULT '',
        default_models_json TEXT NOT NULL DEFAULT '[]',
        fields_json TEXT NOT NULL DEFAULT '[]',
        icon_key TEXT NOT NULL DEFAULT 'default',
        builtin INTEGER NOT NULL DEFAULT 0,
        locked_api_key TEXT NOT NULL DEFAULT '',
        created_at TEXT,
        updated_at TEXT,
        synced_at TEXT NOT NULL
      );
    `);
  },
};
