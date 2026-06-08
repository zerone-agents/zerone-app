import type Database from 'better-sqlite3';
import type { MigrationStep } from '../types';

export const runtimeLocks: MigrationStep = {
  name: 'runtime-locks',
  migrate(db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS session_runtime_locks (
        session_id TEXT PRIMARY KEY,
        lock_id TEXT NOT NULL,
        owner TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_runtime_locks_expires_at ON session_runtime_locks(expires_at);
    `);

    db.exec(`
      CREATE TABLE IF NOT EXISTS permission_requests (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        sdk_session_id TEXT NOT NULL DEFAULT '',
        tool_name TEXT NOT NULL,
        tool_input TEXT NOT NULL,
        decision_reason TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK(status IN ('pending','allow','deny','timeout','aborted')),
        updated_permissions TEXT NOT NULL DEFAULT '[]',
        updated_input TEXT,
        message TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        expires_at TEXT NOT NULL,
        resolved_at TEXT,
        FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_permission_session_status ON permission_requests(session_id, status);
      CREATE INDEX IF NOT EXISTS idx_permission_expires_at ON permission_requests(expires_at);
    `);
  },
};
