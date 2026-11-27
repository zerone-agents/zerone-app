import type Database from 'better-sqlite3';

export type SyncVersion = string;

export interface SyncState {
  sourceId: string;
  version: SyncVersion;
  origin: 'native' | 'imported' | 'pending';
  deleted: boolean;
}

export function readSyncState(db: Database.Database, id: string): SyncState | undefined {
  const row = db.prepare(`SELECT source_id AS sourceId, CAST(current_version AS TEXT) AS version,
    origin, deleted FROM cloud_sync_sessions WHERE app_session_id=?`).get(id) as
    (Omit<SyncState, 'deleted'> & { deleted: number }) | undefined;
  return row && { ...row, deleted: row.deleted === 1 };
}

/** Claim's version zero is a remote state, never a local snapshot version. */
export function parseVersion(value: unknown): bigint {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value)) {
    throw new TypeError('Invalid sync version');
  }
  const version = BigInt(value);
  if (version > BigInt('9223372036854775807')) throw new RangeError('Sync version exceeds int64');
  return version;
}

export function getSourceId(db: Database.Database): string {
  const row = db.prepare('SELECT source_id FROM cloud_sync_identity WHERE id=1').get() as { source_id: string } | undefined;
  if (!row) throw new Error('Cloud sync identity is not installed');
  return row.source_id;
}
