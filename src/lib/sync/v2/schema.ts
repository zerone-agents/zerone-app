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
      CREATE TABLE IF NOT EXISTS cloud_sync_targets (
        target_key TEXT PRIMARY KEY,
        server_identity TEXT NOT NULL,
        origin TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
        include_future INTEGER NOT NULL DEFAULT 0 CHECK (include_future IN (0,1)),
        UNIQUE(server_identity,origin,tenant_id,user_id)
      );
      CREATE TABLE IF NOT EXISTS cloud_sync_bindings (
        target_key TEXT NOT NULL REFERENCES cloud_sync_targets(target_key),
        app_session_id TEXT NOT NULL REFERENCES cloud_sync_sessions(app_session_id),
        PRIMARY KEY(target_key,app_session_id)
      );
      CREATE TABLE IF NOT EXISTS cloud_sync_ack (
        target_key TEXT NOT NULL,
        app_session_id TEXT NOT NULL,
        version INTEGER NOT NULL CHECK (typeof(version)='integer' AND version > 0),
        snapshot_id TEXT NOT NULL CHECK (length(snapshot_id)>0),
        digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
        kind TEXT NOT NULL CHECK (kind IN ('replace','delete')),
        PRIMARY KEY(target_key,app_session_id),
        FOREIGN KEY(target_key,app_session_id) REFERENCES cloud_sync_bindings(target_key,app_session_id)
      );
      CREATE TABLE IF NOT EXISTS cloud_sync_sender_leases (
        target_key TEXT NOT NULL,
        app_session_id TEXT NOT NULL,
        owner TEXT NOT NULL CHECK (length(owner)>0),
        epoch INTEGER NOT NULL CHECK (typeof(epoch)='integer' AND epoch>0),
        expires_at INTEGER NOT NULL CHECK (typeof(expires_at)='integer' AND expires_at>=0),
        PRIMARY KEY(target_key,app_session_id),
        FOREIGN KEY(target_key,app_session_id) REFERENCES cloud_sync_bindings(target_key,app_session_id)
      );
    `);
    db.prepare('INSERT OR IGNORE INTO cloud_sync_identity(id,source_id) VALUES (1,?)').run(randomUUID());
  })();
}
