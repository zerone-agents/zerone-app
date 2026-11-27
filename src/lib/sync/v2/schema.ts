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
      CREATE TABLE IF NOT EXISTS cloud_sync_delivery (
        target_key TEXT NOT NULL,
        app_session_id TEXT NOT NULL,
        failure_count INTEGER NOT NULL DEFAULT 0 CHECK(failure_count>=0),
        retry_after INTEGER NOT NULL DEFAULT 0 CHECK(retry_after>=0),
        problem TEXT CHECK(problem IN ('network','conflict','oversize','invalid-snapshot')),
        PRIMARY KEY(target_key,app_session_id),
        FOREIGN KEY(target_key,app_session_id) REFERENCES cloud_sync_bindings(target_key,app_session_id)
      );
      CREATE TABLE IF NOT EXISTS cloud_sync_target_diagnostics (
        target_key TEXT PRIMARY KEY REFERENCES cloud_sync_targets(target_key),
        problem TEXT NOT NULL CHECK(problem IN ('unsupported','unauthorized','network'))
      );
      CREATE TABLE IF NOT EXISTS cloud_sync_outbox (
        snapshot_id TEXT PRIMARY KEY,
        target_key TEXT NOT NULL,
        app_session_id TEXT NOT NULL,
        version INTEGER NOT NULL CHECK(typeof(version)='integer' AND version>0),
        kind TEXT NOT NULL CHECK(kind IN ('replace','delete')),
        digest TEXT NOT NULL CHECK(length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
        projection_version INTEGER NOT NULL CHECK(projection_version>0),
        frozen_json TEXT CHECK(frozen_json IS NULL OR json_valid(frozen_json)),
        state TEXT NOT NULL CHECK(state IN ('pending','dispatched','blocked','acknowledged','cancelled')),
        UNIQUE(target_key,app_session_id,version),
        FOREIGN KEY(target_key,app_session_id) REFERENCES cloud_sync_bindings(target_key,app_session_id),
        CHECK(state IN ('cancelled','acknowledged') OR frozen_json IS NOT NULL)
      );
      CREATE TABLE IF NOT EXISTS cloud_sync_outbox_records (
        snapshot_id TEXT NOT NULL REFERENCES cloud_sync_outbox(snapshot_id),
        ordinal INTEGER NOT NULL CHECK(ordinal>=0),
        record_id TEXT NOT NULL REFERENCES sdk_message_records(record_id),
        PRIMARY KEY(snapshot_id,ordinal)
      );
      CREATE INDEX IF NOT EXISTS cloud_sync_pins_record ON cloud_sync_outbox_records(record_id);
      CREATE TRIGGER IF NOT EXISTS cloud_sync_no_late_snapshot BEFORE INSERT ON cloud_sync_outbox
      WHEN new.kind='replace' AND (
        EXISTS(SELECT 1 FROM cloud_sync_sessions WHERE app_session_id=new.app_session_id AND deleted=1)
        OR EXISTS(SELECT 1 FROM sdk_deleted_scopes WHERE app_scope_id=new.app_session_id))
      BEGIN SELECT RAISE(ABORT,'sync session deleted or deleting'); END;
      CREATE TRIGGER IF NOT EXISTS cloud_sync_no_cancelled_revival BEFORE UPDATE ON cloud_sync_outbox
      WHEN old.state='cancelled' AND (new.state!='cancelled' OR new.frozen_json IS NOT NULL)
      BEGIN SELECT RAISE(ABORT,'cancelled snapshot cannot be revived'); END;
      CREATE TRIGGER IF NOT EXISTS cloud_sync_pin_active_insert BEFORE INSERT ON cloud_sync_outbox_records
      WHEN NOT EXISTS(SELECT 1 FROM cloud_sync_outbox WHERE snapshot_id=new.snapshot_id AND state IN ('pending','dispatched','blocked'))
      BEGIN SELECT RAISE(ABORT,'snapshot is inactive or cancelled'); END;
      CREATE TRIGGER IF NOT EXISTS cloud_sync_pin_active_update BEFORE UPDATE ON cloud_sync_outbox_records
      WHEN NOT EXISTS(SELECT 1 FROM cloud_sync_outbox WHERE snapshot_id=new.snapshot_id AND state IN ('pending','dispatched','blocked'))
      BEGIN SELECT RAISE(ABORT,'snapshot is inactive or cancelled'); END;
    `);
    const targetColumns = db.prepare('PRAGMA table_info(cloud_sync_targets)').all() as { name: string }[];
    if (!targetColumns.some(column => column.name === 'consent_epoch')) {
      db.exec("ALTER TABLE cloud_sync_targets ADD COLUMN consent_epoch INTEGER NOT NULL DEFAULT 1 CHECK(typeof(consent_epoch)='integer' AND consent_epoch>0)");
    }
    const bindingColumns = db.prepare('PRAGMA table_info(cloud_sync_bindings)').all() as { name: string }[];
    if (!bindingColumns.some(column => column.name === 'selected')) {
      db.exec('ALTER TABLE cloud_sync_bindings ADD COLUMN selected INTEGER NOT NULL DEFAULT 1 CHECK(selected IN (0,1))');
    }
    db.prepare('INSERT OR IGNORE INTO cloud_sync_identity(id,source_id) VALUES (1,?)').run(randomUUID());
  })();
}
