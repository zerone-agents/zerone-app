import type Database from 'better-sqlite3';
import { isRuntimeOwnerDead } from '../db/runtime-owner';

function hasTable(db: Database.Database, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

function formatLockTimestamp(now: number): string {
  return new Date(now).toISOString().replace('T', ' ').split('.')[0];
}

/**
 * Expired locks and locks owned by a process proven dead (ESRCH) cannot block
 * an exclusive startup upgrade. Unknown or live owners remain fail-closed.
 * Rows are left intact for the existing startup reconciliation to clean up.
 */
export function hasBlockingRuntimeLocks(db: Database.Database, now = Date.now()): boolean {
  if (!hasTable(db, 'session_runtime_locks')) return false;
  const rows = db.prepare('SELECT owner FROM session_runtime_locks WHERE expires_at>?')
    .all(formatLockTimestamp(now)) as { owner: string }[];
  return rows.some(row => !isRuntimeOwnerDead(row.owner));
}

export function hasBlockingRootLeases(db: Database.Database, now = Date.now()): boolean {
  if (!hasTable(db, 'sdk_root_leases')) return false;
  const rows = db.prepare('SELECT owner_id FROM sdk_root_leases WHERE expires_at_ms>?')
    .all(now) as { owner_id: string | null }[];
  return rows.some(row => !row.owner_id || !isRuntimeOwnerDead(row.owner_id));
}
