import type Database from 'better-sqlite3';
import type { MigrationStep } from '../types';

export const scenesCache: MigrationStep = {
  name: 'scenes-cache',
  migrate(db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS scenes (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        title_en TEXT NOT NULL DEFAULT '',
        prompt TEXT NOT NULL DEFAULT '',
        prompt_en TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0,
        synced_at TEXT NOT NULL
      );
    `);
  },
};
