import type Database from 'better-sqlite3';
import type { MigrationStep } from '../types';

export const presetKey: MigrationStep = {
  name: 'preset-key',
  migrate(db: Database.Database) {
    const cols = db.prepare("PRAGMA table_info(api_providers)").all() as { name: string }[];
    const colNames = cols.map(c => c.name);
    if (!colNames.includes('preset_key')) {
      db.exec("ALTER TABLE api_providers ADD COLUMN preset_key TEXT");
    }
  },
};
