import type Database from 'better-sqlite3';
import { withSessionStoreMutation } from '../../session-store/write-barrier';
import { getSourceId, parseVersion, readSyncState } from './state';
import { cancelSessionSnapshots } from './outbox';
import { bindFutureNativeSession } from './bindings';

export interface SyncChanges {
  touch(appSessionId: string): void;
  create(appSessionId: string, origin: 'native' | 'pending'): void;
  remove(appSessionId: string): void;
  completeImport(appSessionId: string): void;
}
interface Frame { touched: Set<string>; origins: Map<string,'native'|'pending'|'imported'>; deleted: Set<string> }
const active = new WeakMap<Database.Database, Frame>();

/** Own the commit boundary. Nested calls use savepoints and merge only on success. */
export function withSyncChanges<T>(db: Database.Database, fn: (changes: SyncChanges) => T): T {
  const parent = active.get(db);
  if (!parent && db.inTransaction) throw new Error('Sync changes must own the outermost transaction');
  if (fn.constructor.name === 'AsyncFunction') throw new TypeError('Sync changes require a synchronous callback');
  const frame: Frame = { touched: new Set(), origins: new Map(), deleted: new Set() };
  let live = true;
  const changes: SyncChanges = { touch(id) {
    if (!live || active.get(db) !== frame) throw new Error('Sync change handle is inactive');
    if (typeof id !== 'string' || id.length === 0) throw new TypeError('Session ID is required');
    frame.touched.add(id);
  }, create(id, origin) {
    changes.touch(id);
    if (readSyncState(db,id)) throw new Error('Sync session identity already exists');
    if (origin !== 'native' && origin !== 'pending') throw new TypeError('Invalid creation origin');
    frame.origins.set(id,origin);
  }, remove(id) {
    changes.touch(id);
    frame.deleted.add(id);
  }, completeImport(id) {
    const current = readSyncState(db,id);
    if (current?.deleted || current?.origin === 'native') throw new Error('Session cannot be admitted as imported');
    const proof = db.prepare(`SELECT 1 FROM sdk_imports i
      JOIN chat_sessions c ON c.id=i.app_session_id AND c.sdk_session_id=i.session_id
      JOIN sdk_sessions s ON s.session_id=i.session_id AND s.deleted_at IS NULL AND s.current_branch_id IS NOT NULL
      JOIN sdk_operation_receipts r ON r.session_id=i.session_id AND r.operation_id=i.operation_id
      WHERE i.app_session_id=? AND i.state='imported' AND r.recycled=0
      AND json_extract(r.receipt_json,'$.kind')='import'`).get(id);
    if (!proof) throw new Error('Committed import evidence required');
    if (current?.origin === 'imported') return;
    changes.touch(id);
    frame.origins.set(id,'imported');
  } };
  return db.transaction(() => withSessionStoreMutation(db, () => {
    active.set(db, frame);
    try {
      const result = fn(changes);
      if (result !== null && (typeof result === 'object' || typeof result === 'function') && 'then' in result) {
        throw new TypeError('Sync changes require a synchronous callback');
      }
      if (!parent) {
        for (const id of frame.touched) {
          const previous = readSyncState(db, id);
          if (previous?.deleted) {
            if (frame.deleted.has(id)) continue;
            throw new Error('Cannot change deleted sync session');
          }
          if (frame.deleted.has(id)) cancelSessionSnapshots(db,id);
          if (previous) {
            const version = parseVersion(previous.version) + BigInt(1);
            parseVersion(version.toString());
            db.prepare("DELETE FROM cloud_sync_delivery WHERE app_session_id=? AND problem='invalid-snapshot'").run(id);
            db.prepare('UPDATE cloud_sync_sessions SET current_version=?,deleted=?,origin=? WHERE app_session_id=?').run(version, frame.deleted.has(id)?1:0, frame.origins.get(id)??previous.origin, id);
          } else {
            db.prepare(`INSERT INTO cloud_sync_sessions(app_session_id,source_id,current_version,origin,deleted)
              VALUES (?,?,1,?,?)`).run(id, getSourceId(db),frame.origins.get(id)??'pending',frame.deleted.has(id)?1:0);
            if (frame.origins.get(id) === 'native' && !frame.deleted.has(id)) bindFutureNativeSession(db,id);
          }
        }
      }
      // Only publish touches after this savepoint has finished its business work.
      if (parent) {
        for (const id of frame.touched) parent.touched.add(id);
        for (const [id,origin] of frame.origins) parent.origins.set(id,origin);
        for (const id of frame.deleted) parent.deleted.add(id);
      }
      return result;
    } finally {
      live = false;
      if (parent) active.set(db, parent); else active.delete(db);
    }
  })).immediate();
}
