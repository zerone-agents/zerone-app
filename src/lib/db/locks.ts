import { withSessionStoreMutation } from '../session-store/write-barrier';
import { getDb } from './connection';
import { StreamGenerationStore } from './stream-generations';
import { isRuntimeOwnerDead, runtimeOwner } from './runtime-owner';

export function acquireSessionLock(
  sessionId: string,
  lockId: string,
  owner: string,
  ttlSec: number = 300,
): boolean {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const expiresAt = new Date(Date.now() + ttlSec * 1000).toISOString().replace('T', ' ').split('.')[0];

  const txn = db.transaction(() => {
    db.prepare("DELETE FROM session_runtime_locks WHERE expires_at <= ?").run(now);
    try {
      db.prepare(
        'INSERT INTO session_runtime_locks (session_id, lock_id, owner, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(sessionId, lockId, runtimeOwner(owner), expiresAt, now, now);
      return true;
    } catch {
      return false;
    }
  });

  return txn();
}

export function renewSessionLock(
  sessionId: string,
  lockId: string,
  ttlSec: number = 300,
): boolean {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const expiresAt = new Date(Date.now() + ttlSec * 1000).toISOString().replace('T', ' ').split('.')[0];

  const result = db.prepare(
    'UPDATE session_runtime_locks SET expires_at = ?, updated_at = ? WHERE session_id = ? AND lock_id = ? AND expires_at > ?'
  ).run(expiresAt, now, sessionId, lockId, now);

  return result.changes > 0;
}

export function releaseSessionLock(sessionId: string, lockId: string): boolean {
  const db = getDb();
  const result = db.prepare(
    'DELETE FROM session_runtime_locks WHERE session_id = ? AND lock_id = ?'
  ).run(sessionId, lockId);
  return result.changes > 0;
}

export function setSessionRuntimeStatus(
  sessionId: string,
  status: string,
  error?: string,
): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.transaction(() => withSessionStoreMutation(db, () => db.prepare(
    'UPDATE chat_sessions SET runtime_status = ?, runtime_updated_at = ?, runtime_error = ? WHERE id = ?'
  ).run(status, now, error || '', sessionId)))();
}

/**
 * Reconcile expired or provably dead owners, not merely an empty local registry.
 * SDK journals, producer records and committed history remain recovery evidence.
 */
export function resetStaleRuntimeState(): void {
  const db = getDb();
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString().replace('T', ' ').split('.')[0];
  db.transaction(() => {
    const locks = db.prepare('SELECT lock_id,owner FROM session_runtime_locks WHERE expires_at>?').all(now) as { lock_id: string; owner: string }[];
    for (const lock of locks) if (isRuntimeOwnerDead(lock.owner)) {
      db.prepare('DELETE FROM session_runtime_locks WHERE lock_id=? AND owner=?').run(lock.lock_id, lock.owner);
    }
    const leases = db.prepare('SELECT root_session_id,owner_id FROM sdk_root_leases WHERE expires_at_ms>?').all(nowMs) as { root_session_id: string; owner_id: string }[];
    for (const lease of leases) if (isRuntimeOwnerDead(lease.owner_id)) {
      // Expire, rather than erase, the fencing identity so pending journal evidence survives.
      db.prepare('UPDATE sdk_root_leases SET expires_at_ms=? WHERE root_session_id=? AND owner_id=?').run(nowMs, lease.root_session_id, lease.owner_id);
    }
  }).immediate();
  const statusResult = db.transaction(() => withSessionStoreMutation(db, () => db.prepare(
    `UPDATE chat_sessions SET runtime_status = 'idle', runtime_updated_at = ?, runtime_error = ? WHERE runtime_status != 'idle'
      AND NOT EXISTS (SELECT 1 FROM session_runtime_locks l WHERE l.session_id=chat_sessions.id AND l.expires_at>?)
      AND NOT EXISTS (SELECT 1 FROM sdk_session_bindings b JOIN sdk_root_leases l ON l.root_session_id=b.root_session_id
        WHERE b.app_session_id=chat_sessions.id AND l.expires_at_ms>?)`
  ).run(now, 'Server process restarted', now, nowMs)))();
  const locksResult = db.prepare('DELETE FROM session_runtime_locks WHERE expires_at<=?').run(now);
  const interrupted = new StreamGenerationStore(db).interruptUncommittedGenerations(nowMs, true, {
    protectSameProcessClaims: false,
  });
  if (statusResult.changes > 0 || locksResult.changes > 0 || interrupted > 0) {
    console.log(
      `[db] reset stale runtime state: sessions=${statusResult.changes}, locks=${locksResult.changes}, streams=${interrupted}`
    );
  }
}
