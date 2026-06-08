import type Database from 'better-sqlite3';
import type { MigrationStep } from '../types';

export const dropLegacyColumns: MigrationStep = {
  name: 'drop-legacy-columns',
  migrate(db: Database.Database) {
    const cols = db.prepare("PRAGMA table_info(api_providers)").all() as { name: string }[];
    const colNames = new Set(cols.map(c => c.name));

    if (colNames.has('is_active')) {
      if (colNames.has('extra_env')) {
        db.prepare('ALTER TABLE api_providers DROP COLUMN extra_env').run();
      }

      if (colNames.has('provider_type')) {
        db.prepare('ALTER TABLE api_providers DROP COLUMN provider_type').run();
      }

      db.prepare('ALTER TABLE api_providers DROP COLUMN is_active').run();
    }

    if (colNames.has('env_overrides_json')) {
      db.prepare('ALTER TABLE api_providers DROP COLUMN env_overrides_json').run();
    }
  },
};
