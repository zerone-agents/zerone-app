import type Database from 'better-sqlite3';
import { withSessionStoreMutation } from './write-barrier';
import { collectUnreferencedRecords } from './gc';

interface SessionOrigin {
  origin: 'native' | 'imported' | 'pending';
  deleted: boolean;
}

/** Only local import eligibility and tombstones survive the v1008 upgrade. */
export function installSessionOrigins(db: Database.Database): void {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS sdk_session_origins (
        app_session_id TEXT PRIMARY KEY,
        origin TEXT NOT NULL CHECK (origin IN ('native','imported','pending')),
        deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0,1))
      );
    `);
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cloud_sync_sessions'").get()) {
      db.exec(`
        INSERT INTO sdk_session_origins (app_session_id, origin, deleted)
          SELECT app_session_id, origin, deleted FROM cloud_sync_sessions;
        DROP TABLE IF EXISTS cloud_sync_outbox_records;
        DROP TABLE IF EXISTS cloud_sync_outbox;
        DROP TABLE IF EXISTS cloud_sync_target_diagnostics;
        DROP TABLE IF EXISTS cloud_sync_delivery;
        DROP TABLE IF EXISTS cloud_sync_sender_leases;
        DROP TABLE IF EXISTS cloud_sync_ack;
        DROP TABLE IF EXISTS cloud_sync_bindings;
        DROP TABLE IF EXISTS cloud_sync_targets;
        DROP TABLE cloud_sync_sessions;
        DROP TABLE IF EXISTS cloud_sync_identity;
      `);
      collectUnreferencedRecords(db);
    }
    db.exec(`INSERT OR IGNORE INTO sdk_session_origins (app_session_id, origin)
      SELECT id, 'pending' FROM chat_sessions`);
  }).immediate();
}

export function readSessionOrigin(db: Database.Database, id: string): SessionOrigin | undefined {
  const row = db.prepare('SELECT origin, deleted FROM sdk_session_origins WHERE app_session_id=?')
    .get(id) as { origin: SessionOrigin['origin']; deleted: number } | undefined;
  return row && { origin: row.origin, deleted: row.deleted === 1 };
}

export interface SessionWrite {
  create(id: string, origin: 'native' | 'pending'): void;
  remove(id: string): void;
  completeImport(id: string): void;
}

/** Each nested write uses a savepoint under the same local write barrier. */
export function withSessionWrite<T>(db: Database.Database, work: (sessions: SessionWrite) => T): T {
  if (work.constructor.name === 'AsyncFunction') throw new TypeError('Session writes must be synchronous');
  return db.transaction(() => withSessionStoreMutation(db, () => {
    let active = true;
    function checkWrite(id: string) {
      if (!active) throw new Error('Session write handle is inactive');
      if (typeof id !== 'string' || !id) throw new TypeError('Session ID is required');
    }
    const sessions: SessionWrite = {
      create(id, origin) {
        checkWrite(id);
        if (origin !== 'native' && origin !== 'pending') throw new TypeError('Invalid session origin');
        db.prepare('INSERT INTO sdk_session_origins(app_session_id, origin) VALUES (?, ?)').run(id, origin);
      },
      remove(id) {
        checkWrite(id);
        db.prepare(`INSERT INTO sdk_session_origins(app_session_id, origin, deleted) VALUES (?, 'pending', 1)
          ON CONFLICT(app_session_id) DO UPDATE SET deleted=1`).run(id);
      },
      completeImport(id) {
        checkWrite(id);
        const current = readSessionOrigin(db, id);
        if (current?.deleted || current?.origin === 'native') throw new Error('Session cannot be admitted as imported');
        const proof = db.prepare(`SELECT 1 FROM sdk_imports i
          JOIN chat_sessions c ON c.id=i.app_session_id AND c.sdk_session_id=i.session_id
          JOIN sdk_sessions s ON s.session_id=i.session_id AND s.deleted_at IS NULL AND s.current_branch_id IS NOT NULL
          JOIN sdk_operation_receipts r ON r.session_id=i.session_id AND r.operation_id=i.operation_id
          WHERE i.app_session_id=? AND i.state='imported' AND r.recycled=0
          AND json_extract(r.receipt_json,'$.kind')='import'`).get(id);
        if (!proof) throw new Error('Committed import evidence required');
        db.prepare(`INSERT INTO sdk_session_origins(app_session_id, origin) VALUES (?, 'imported')
          ON CONFLICT(app_session_id) DO UPDATE SET origin='imported'`).run(id);
      },
    };
    try {
      return work(sessions);
    } finally {
      active = false;
    }
  })).immediate();
}
