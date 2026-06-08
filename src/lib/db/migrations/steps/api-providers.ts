import type Database from 'better-sqlite3';
import type { MigrationStep } from '../types';

export const apiProviders: MigrationStep = {
  name: 'api-providers',
  migrate(db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS api_providers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        provider_type TEXT NOT NULL DEFAULT 'anthropic',
        base_url TEXT NOT NULL DEFAULT '',
        api_key TEXT NOT NULL DEFAULT '',
        is_active INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        extra_env TEXT NOT NULL DEFAULT '{}',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);

    {
      const providerCols = db.prepare("PRAGMA table_info(api_providers)").all() as { name: string }[];
      const provColNames = providerCols.map(c => c.name);
      if (!provColNames.includes('provider_type')) {
        db.exec("ALTER TABLE api_providers ADD COLUMN provider_type TEXT NOT NULL DEFAULT 'anthropic'");
      }
      if (!provColNames.includes('is_active')) {
        db.exec("ALTER TABLE api_providers ADD COLUMN is_active INTEGER NOT NULL DEFAULT 0");
      }
      if (!provColNames.includes('sort_order')) {
        db.exec("ALTER TABLE api_providers ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0");
      }
      if (!provColNames.includes('extra_env')) {
        db.exec("ALTER TABLE api_providers ADD COLUMN extra_env TEXT NOT NULL DEFAULT '{}'");
      }
      if (!provColNames.includes('notes')) {
        db.exec("ALTER TABLE api_providers ADD COLUMN notes TEXT NOT NULL DEFAULT ''");
      }
      if (!provColNames.includes('created_at')) {
        db.exec("ALTER TABLE api_providers ADD COLUMN created_at TEXT NOT NULL DEFAULT (datetime('now'))");
      }
      if (!provColNames.includes('updated_at')) {
        db.exec("ALTER TABLE api_providers ADD COLUMN updated_at TEXT NOT NULL DEFAULT (datetime('now'))");
      }
      if (!provColNames.includes('protocol')) {
        db.exec("ALTER TABLE api_providers ADD COLUMN protocol TEXT NOT NULL DEFAULT ''");
      }
      if (!provColNames.includes('headers_json')) {
        db.exec("ALTER TABLE api_providers ADD COLUMN headers_json TEXT NOT NULL DEFAULT '{}'");
      }
      if (!provColNames.includes('role_models_json')) {
        db.exec("ALTER TABLE api_providers ADD COLUMN role_models_json TEXT NOT NULL DEFAULT '{}'");
      }
      if (!provColNames.includes('options_json')) {
        db.exec("ALTER TABLE api_providers ADD COLUMN options_json TEXT NOT NULL DEFAULT '{}'");
      }
      if (!provColNames.includes('is_builtin')) {
        db.exec("ALTER TABLE api_providers ADD COLUMN is_builtin INTEGER NOT NULL DEFAULT 0");
      }
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS provider_models (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        capabilities_json TEXT NOT NULL DEFAULT '{}',
        variants_json TEXT NOT NULL DEFAULT '{}',
        sort_order INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (provider_id) REFERENCES api_providers(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_provider_models_provider_id ON provider_models(provider_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_provider_models_provider_model ON provider_models(provider_id, model_id);
    `);
  },
};
