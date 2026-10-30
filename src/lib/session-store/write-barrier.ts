import type Database from 'better-sqlite3';

const grants = new WeakMap<Database.Database, number>();
/** Connection-local capability: old binaries cannot inherit this from the database. */
export function registerSessionStoreWriter(db: Database.Database): void {
  if (grants.has(db)) return;
  grants.set(db, 0);
  db.function('zerone_sessionstore_writer', () => (grants.get(db) ?? 0) > 0 ? 1 : 0);
}
export function withSessionStoreMutation<T>(db: Database.Database, work: () => T): T {
  registerSessionStoreWriter(db);
  if (!db.inTransaction) throw new Error('SessionStore mutation requires a transaction');
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sdk_store_control'").get() && db.prepare("SELECT 1 FROM sdk_store_control WHERE cutover_state='preparing'").get()) throw new Error('SessionStore cutover is preparing');
  if (work.constructor.name === 'AsyncFunction') throw new Error('SessionStore mutation must be synchronous');
  const previous = grants.get(db)!;
  grants.set(db, previous + 1);
  try {
    const result = work();
    if (result && typeof (result as { then?: unknown }).then === 'function') throw new Error('SessionStore mutation must be synchronous');
    return result;
  } finally { grants.set(db, previous); }
}

/** Installed atomically with preparing; persists across process restart. */
export function installSessionStoreWriteBarrier(db: Database.Database): void {
  const frozen = "(SELECT cutover_state FROM sdk_store_control WHERE id=1)!='legacy'";
  db.transaction(() => {
    for (const table of ['messages','stream_generation_messages']) {
      for (const event of ['INSERT','UPDATE']) db.exec(`CREATE TRIGGER IF NOT EXISTS sdk_cutover_${table}_${event.toLowerCase()}
        BEFORE ${event} ON ${table} WHEN ${frozen}
        BEGIN SELECT RAISE(ABORT,'Legacy message writer is disabled'); END`);
    }
    for (const event of ['INSERT','UPDATE','DELETE']) db.exec(`CREATE TRIGGER IF NOT EXISTS sdk_cutover_chat_${event.toLowerCase()}
      BEFORE ${event} ON chat_sessions WHEN ${frozen} AND zerone_sessionstore_writer()!=1
      BEGIN SELECT RAISE(ABORT,'SessionStore writer authorization required'); END`);
    for (const table of ['messages','stream_generation_messages','stream_generations','stream_session_revisions']) {
      db.exec(`CREATE TRIGGER IF NOT EXISTS sdk_cutover_${table}_delete BEFORE DELETE ON ${table}
        WHEN ${frozen} AND zerone_sessionstore_writer()!=1
        BEGIN SELECT RAISE(ABORT,'SessionStore deletion authorization required'); END`);
    }
    db.exec(`CREATE TRIGGER IF NOT EXISTS sdk_cutover_chat_purge BEFORE DELETE ON chat_sessions WHEN ${frozen} AND (
      EXISTS(SELECT 1 FROM sdk_sessions WHERE app_scope_id=old.id AND deleted_at IS NULL) OR
      EXISTS(SELECT 1 FROM sdk_generation_producers WHERE app_session_id=old.id AND ended=0) OR
      EXISTS(SELECT 1 FROM sdk_operation_journal WHERE app_session_id=old.id AND state IN ('prepared','committed')))
      BEGIN SELECT RAISE(ABORT,'SessionStore purge is incomplete'); END`);
  })();
}
