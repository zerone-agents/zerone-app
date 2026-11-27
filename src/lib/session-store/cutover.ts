import type Database from 'better-sqlite3';

export type CutoverState = 'legacy' | 'preparing' | 'active';

export function readCutoverState(db: Database.Database): CutoverState {
  const row = db.prepare('SELECT cutover_state FROM sdk_store_control WHERE id = 1').get() as
    { cutover_state: CutoverState } | undefined;
  if (!row) throw new Error('SessionStore schema is not installed');
  return row.cutover_state;
}

export function assertSessionStoreReady(db: Database.Database): void {
  if (readCutoverState(db) !== 'active') throw new Error('SessionStore is not active');
}
