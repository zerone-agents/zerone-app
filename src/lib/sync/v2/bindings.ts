import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { TargetKey } from './protocol';
import { parseVersion, readSyncState } from './state';

export function findTargetKey(db: Database.Database, target: TargetKey): string | undefined {
  return db.prepare('SELECT target_key FROM cloud_sync_targets WHERE server_identity=? AND origin=? AND tenant_id=? AND user_id=?')
    .pluck().get(target.serverIdentity, target.origin, target.tenantId, target.userId) as string | undefined;
}

export function revokeSyncConsent(db: Database.Database, key: string): void {
  if (!db.inTransaction) throw new Error('Consent revocation requires a transaction');
  const epoch = db.prepare('SELECT CAST(consent_epoch AS TEXT) FROM cloud_sync_targets WHERE target_key=?').pluck().get(key) as string;
  const next = (parseVersion(epoch) + BigInt(1)).toString(); parseVersion(next);
  db.prepare('UPDATE cloud_sync_targets SET enabled=0,consent_epoch=? WHERE target_key=?').run(BigInt(next), key);
  db.prepare('UPDATE cloud_sync_sender_leases SET expires_at=0 WHERE target_key=?').run(key);
}

/** The app has one authenticated deployment/account at a time. Queues survive switches. */
export function reconcileSyncAccount(db: Database.Database, identity: Pick<TargetKey, 'origin' | 'tenantId' | 'userId'> | null): void {
  db.transaction(() => {
    const targets = db.prepare('SELECT target_key,origin,tenant_id,user_id FROM cloud_sync_targets WHERE enabled=1').all() as
      { target_key: string; origin: string; tenant_id: string; user_id: string }[];
    for (const target of targets) {
      if (!identity || target.origin !== identity.origin || target.tenant_id !== identity.tenantId || target.user_id !== identity.userId) revokeSyncConsent(db, target.target_key);
    }
  }).immediate();
}

export function pauseTarget(db: Database.Database, target: TargetKey): void {
  db.transaction(() => { const key = findTargetKey(db, target); if (key) revokeSyncConsent(db, key); }).immediate();
}

export function configureSync(db: Database.Database, target: TargetKey, selection: { sessionIds: string[]; includeFuture: boolean }): void {
  const url = new URL(target.origin);
  if (!['https:', 'http:'].includes(url.protocol) || url.origin !== target.origin || !target.serverIdentity || !target.tenantId || !target.userId) throw new Error('Invalid sync target');
  if (!Array.isArray(selection.sessionIds) || !selection.sessionIds.every(id => typeof id === 'string' && id.length > 0) || typeof selection.includeFuture !== 'boolean') throw new Error('Invalid sync selection');
  db.transaction(() => {
    const ids = [...new Set(selection.sessionIds)];
    for (const id of ids) {
      const state = readSyncState(db, id);
      if (!state || state.origin === 'pending' || state.deleted || !db.prepare('SELECT 1 FROM chat_sessions WHERE id=?').get(id)) throw new Error('Selected session is not eligible for sync');
    }
    let key = findTargetKey(db, target);
    if (!key) {
      key = randomUUID();
      db.prepare('INSERT INTO cloud_sync_targets(target_key,server_identity,origin,tenant_id,user_id) VALUES (?,?,?,?,?)')
        .run(key, target.serverIdentity, target.origin, target.tenantId, target.userId);
    }
    const active = db.prepare('SELECT target_key FROM cloud_sync_targets WHERE enabled=1 OR target_key=?').pluck().all(key) as string[];
    for (const previous of active) revokeSyncConsent(db, previous);
    db.prepare('UPDATE cloud_sync_bindings SET selected=0 WHERE target_key=?').run(key);
    const bind = db.prepare(`INSERT INTO cloud_sync_bindings(target_key,app_session_id,selected) VALUES (?,?,1)
      ON CONFLICT(target_key,app_session_id) DO UPDATE SET selected=1`);
    for (const id of ids) bind.run(key, id);
    db.prepare('UPDATE cloud_sync_targets SET enabled=1,include_future=? WHERE target_key=?').run(selection.includeFuture ? 1 : 0, key);
    db.prepare('DELETE FROM cloud_sync_target_diagnostics WHERE target_key=?').run(key);
  }).immediate();
}

/** Called only from a native creation's outer commit, never from import activation. */
export function bindFutureNativeSession(db: Database.Database, id: string): void {
  if (!db.inTransaction) throw new Error('Future binding requires the creation transaction');
  db.prepare(`INSERT INTO cloud_sync_bindings(target_key,app_session_id,selected)
    SELECT target_key,?,1 FROM cloud_sync_targets WHERE enabled=1 AND include_future=1`).run(id);
}

export type SyncSessionStatus = 'synced' | 'paused' | 'pending' | 'delete-pending' | 'conflict' | 'blocked';
export interface SyncStatus {
  enabled: boolean;
  includeFuture: boolean;
  problem: string | null;
  sessions: { appSessionId: string; selected: boolean; version: string; ackVersion: string | null; deleted: boolean; status: SyncSessionStatus }[];
  available: { appSessionId: string; title: string; origin: 'native' | 'imported' }[];
  pendingImports: number;
}
export function getSyncStatus(db: Database.Database, target: TargetKey): SyncStatus {
  return db.transaction(() => {
    const key = findTargetKey(db, target);
    const targetRow = key ? db.prepare('SELECT enabled,include_future FROM cloud_sync_targets WHERE target_key=?').get(key) as { enabled: number; include_future: number } : undefined;
    const rows = key ? db.prepare(`SELECT s.app_session_id AS appSessionId,b.selected,CAST(s.current_version AS TEXT) AS version,
      CAST(a.version AS TEXT) AS ackVersion,s.deleted,d.problem FROM cloud_sync_bindings b JOIN cloud_sync_sessions s USING(app_session_id)
      LEFT JOIN cloud_sync_ack a ON a.target_key=b.target_key AND a.app_session_id=b.app_session_id
      LEFT JOIN cloud_sync_delivery d ON d.target_key=b.target_key AND d.app_session_id=b.app_session_id
      WHERE b.target_key=? ORDER BY b.app_session_id`).all(key) as
      { appSessionId: string; selected: number; version: string; ackVersion: string | null; deleted: number; problem: string | null }[] : [];
    return {
      enabled: !!targetRow?.enabled, includeFuture: !!targetRow?.include_future,
      problem: key ? db.prepare('SELECT problem FROM cloud_sync_target_diagnostics WHERE target_key=?').pluck().get(key) as string | undefined ?? null : null,
      sessions: rows.map(row => {
        const status: SyncSessionStatus = row.ackVersion && parseVersion(row.ackVersion) >= parseVersion(row.version) ? 'synced'
          : row.problem === 'conflict' ? 'conflict' : row.problem === 'oversize' || row.problem === 'invalid-snapshot' ? 'blocked'
          : !targetRow?.enabled || !row.selected && !row.deleted ? 'paused' : row.deleted ? 'delete-pending' : 'pending';
        return { appSessionId: row.appSessionId, selected: !!row.selected, version: row.version, ackVersion: row.ackVersion, deleted: !!row.deleted, status };
      }),
      available: db.prepare(`SELECT s.app_session_id AS appSessionId,c.title,s.origin FROM cloud_sync_sessions s JOIN chat_sessions c ON c.id=s.app_session_id
        WHERE s.origin IN ('native','imported') AND s.deleted=0 ORDER BY c.updated_at DESC,c.id`).all() as SyncStatus['available'],
      pendingImports: db.prepare("SELECT COUNT(*) FROM cloud_sync_sessions WHERE origin='pending' AND deleted=0").pluck().get() as number,
    };
  })();
}
