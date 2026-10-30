import type Database from 'better-sqlite3';
import { getSourceId, parseVersion, readSyncState } from './state';

export interface SyncChanges { touch(appSessionId: string): void }
interface Frame { touched: Set<string> }
const active = new WeakMap<Database.Database, Frame>();

/** Own the commit boundary. Nested calls use savepoints and merge only on success. */
export function withSyncChanges<T>(db: Database.Database, fn: (changes: SyncChanges) => T): T {
  const parent = active.get(db);
  if (!parent && db.inTransaction) throw new Error('Sync changes must own the outermost transaction');
  if (fn.constructor.name === 'AsyncFunction') throw new TypeError('Sync changes require a synchronous callback');
  const frame: Frame = { touched: new Set() };
  let live = true;
  const changes: SyncChanges = { touch(id) {
    if (!live || active.get(db) !== frame) throw new Error('Sync change handle is inactive');
    if (typeof id !== 'string' || id.length === 0) throw new TypeError('Session ID is required');
    frame.touched.add(id);
  } };
  return db.transaction(() => {
    active.set(db, frame);
    try {
      const result = fn(changes);
      if (result !== null && (typeof result === 'object' || typeof result === 'function') && 'then' in result) {
        throw new TypeError('Sync changes require a synchronous callback');
      }
      if (!parent) {
        for (const id of frame.touched) {
          const previous = readSyncState(db, id);
          if (previous?.deleted) throw new Error('Cannot change deleted sync session');
          if (previous) {
            const version = parseVersion(previous.version) + BigInt(1);
            parseVersion(version.toString());
            db.prepare('UPDATE cloud_sync_sessions SET current_version=? WHERE app_session_id=?').run(version, id);
          } else {
            db.prepare(`INSERT INTO cloud_sync_sessions(app_session_id,source_id,current_version,origin)
              VALUES (?,?,1,'pending')`).run(id, getSourceId(db));
          }
        }
      }
      // Only publish touches after this savepoint has finished its business work.
      if (parent) for (const id of frame.touched) parent.touched.add(id);
      return result;
    } finally {
      live = false;
      if (parent) active.set(db, parent); else active.delete(db);
    }
  }).immediate();
}
