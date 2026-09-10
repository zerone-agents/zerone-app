import { getDb } from './connection';
import { StreamGenerationStore } from './stream-generations';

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
    db.prepare("DELETE FROM session_runtime_locks WHERE expires_at < ?").run(now);
    try {
      db.prepare(
        'INSERT INTO session_runtime_locks (session_id, lock_id, owner, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(sessionId, lockId, owner, expiresAt, now, now);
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
    'UPDATE session_runtime_locks SET expires_at = ?, updated_at = ? WHERE session_id = ? AND lock_id = ?'
  ).run(expiresAt, now, sessionId, lockId);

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
  db.prepare(
    'UPDATE chat_sessions SET runtime_status = ?, runtime_updated_at = ?, runtime_error = ? WHERE id = ?'
  ).run(status, now, error || '', sessionId);
}

/**
 * Reset all non-idle runtime statuses to idle and clear runtime locks.
 *
 * This must run once per server process startup (not per connection). It
 * reconciles the DB with the fact that a previous server process may have been
 * killed (Electron utilityProcess restart, crash, etc.) before it could mark
 * sessions idle, leaving `runtime_status` inconsistent with the empty in-memory
 * StreamRegistry of the new process.
 */
export function resetStaleRuntimeState(): void {
  const db = getDb();
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString().replace('T', ' ').split('.')[0];
  const statusResult = db.prepare(
    "UPDATE chat_sessions SET runtime_status = 'idle', runtime_updated_at = ?, runtime_error = ? WHERE runtime_status != 'idle'"
  ).run(now, 'Server process restarted');
  const locksResult = db.prepare('DELETE FROM session_runtime_locks').run();
  const interrupted = new StreamGenerationStore(db).interruptUncommittedGenerations(nowMs);
  if (statusResult.changes > 0 || locksResult.changes > 0 || interrupted > 0) {
    console.log(
      `[db] reset stale runtime state: sessions=${statusResult.changes}, locks=${locksResult.changes}, streams=${interrupted}`
    );
  }
}
