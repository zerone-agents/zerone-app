import type Database from 'better-sqlite3';
import type { MigrationStep } from '../types';

export const memoryFootprintsTable: MigrationStep = {
  name: 'memory-footprints-table',
  migrate(db: Database.Database): void {
    db.exec(`
      CREATE TABLE IF NOT EXISTS memory_footprints (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        target TEXT NOT NULL CHECK(target IN ('memory', 'user', 'workspace')),
        action TEXT NOT NULL CHECK(action IN ('add', 'replace', 'remove')),
        content TEXT NOT NULL,
        old_content TEXT,
        workspace_path TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_memory_footprints_session ON memory_footprints(session_id);
      CREATE INDEX IF NOT EXISTS idx_memory_footprints_target ON memory_footprints(target);
      CREATE INDEX IF NOT EXISTS idx_memory_footprints_created ON memory_footprints(created_at DESC);
    `);
  },
};
