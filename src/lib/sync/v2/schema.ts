import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';

/** Local identity/state only. Installation never authorizes an upload. */
export function installCloudSyncSchema(db: Database.Database): void {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS cloud_sync_identity (
        id INTEGER PRIMARY KEY CHECK (id=1),
        source_id TEXT NOT NULL UNIQUE
      );
      CREATE TABLE IF NOT EXISTS cloud_sync_sessions (
        app_session_id TEXT PRIMARY KEY,
        source_id TEXT NOT NULL REFERENCES cloud_sync_identity(source_id),
        current_version INTEGER NOT NULL CHECK (typeof(current_version)='integer' AND current_version > 0),
        origin TEXT NOT NULL CHECK (origin IN ('native','imported','pending')),
        deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0,1))
      );
    `);
    db.prepare('INSERT OR IGNORE INTO cloud_sync_identity(id,source_id) VALUES (1,?)').run(randomUUID());
  })();
}
