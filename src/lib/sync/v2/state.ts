import type Database from 'better-sqlite3';

export type SyncVersion = string;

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
