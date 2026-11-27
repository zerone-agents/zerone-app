import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { readCutoverState } from '../../session-store/cutover';
import { parseVersion } from './state';

export interface SenderLease { targetKey: string; appSessionId: string; owner: string; epoch: string; consentEpoch: string }
export class SenderLeaseLost extends Error { constructor() { super('Sync sender lease lost'); } }

function active(db: Database.Database, targetKey: string, id: string, consentEpoch: string): boolean {
  return readCutoverState(db) === 'active' && !!db.prepare(`SELECT 1 FROM cloud_sync_targets t
    JOIN cloud_sync_bindings b USING(target_key) JOIN cloud_sync_sessions s USING(app_session_id)
    WHERE t.target_key=? AND b.app_session_id=? AND t.enabled=1 AND t.consent_epoch=? AND (b.selected=1 OR s.deleted=1)`)
    .get(targetKey, id, BigInt(consentEpoch));
}

export function acquireSenderLease(db: Database.Database, targetKey: string, appSessionId: string, clock: () => number, ttl: number, consentEpoch: string): SenderLease | null {
  return db.transaction(() => {
    const now = clock();
    if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(ttl) || ttl <= 0 || !Number.isSafeInteger(now + ttl)) throw new Error('Invalid sync lease clock');
    if (!active(db, targetKey, appSessionId, consentEpoch)) return null;
    const previous = db.prepare('SELECT CAST(epoch AS TEXT) AS epoch,expires_at FROM cloud_sync_sender_leases WHERE target_key=? AND app_session_id=?')
      .get(targetKey, appSessionId) as { epoch: string; expires_at: number } | undefined;
    if (previous && previous.expires_at > now) return null;
    const epoch = previous ? (parseVersion(previous.epoch) + BigInt(1)).toString() : '1';
    parseVersion(epoch);
    const lease = { targetKey, appSessionId, owner: randomUUID(), epoch, consentEpoch };
    db.prepare(`INSERT INTO cloud_sync_sender_leases(target_key,app_session_id,owner,epoch,expires_at) VALUES (?,?,?,?,?)
      ON CONFLICT(target_key,app_session_id) DO UPDATE SET owner=excluded.owner,epoch=excluded.epoch,expires_at=excluded.expires_at`)
      .run(targetKey, appSessionId, lease.owner, BigInt(epoch), now + ttl);
    return lease;
  }).immediate();
}

/** Validate fencing in the same SQLite transaction as dispatch/acknowledgement. */
export function withSenderLease<T>(db: Database.Database, lease: SenderLease, now: () => number, fn: () => T): T {
  return db.transaction(() => {
    if (!active(db, lease.targetKey, lease.appSessionId, lease.consentEpoch) || !db.prepare(`SELECT 1 FROM cloud_sync_sender_leases
      WHERE target_key=? AND app_session_id=? AND owner=? AND epoch=? AND expires_at>?`)
      .get(lease.targetKey, lease.appSessionId, lease.owner, BigInt(lease.epoch), now())) throw new SenderLeaseLost();
    return fn();
  }).immediate();
}

export function releaseSenderLease(db: Database.Database, lease: SenderLease): void {
  // Preserve epoch across releases; a late owner can never release its successor.
  db.prepare(`UPDATE cloud_sync_sender_leases SET expires_at=0
    WHERE target_key=? AND app_session_id=? AND owner=? AND epoch=?`)
    .run(lease.targetKey, lease.appSessionId, lease.owner, BigInt(lease.epoch));
}
