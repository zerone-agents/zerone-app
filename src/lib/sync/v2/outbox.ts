import type Database from 'better-sqlite3';
import { collectUnreferencedRecords } from '../../session-store/gc';

/** Called inside the final App deletion transaction; retain only acknowledgement identity. */
export function cancelSessionSnapshots(db: Database.Database, appSessionId: string): void {
  if (!db.inTransaction) throw new Error('Snapshot cancellation requires a transaction');
  // The delete supersedes every replace attempt, including any HTTP reply still in flight.
  db.prepare('UPDATE cloud_sync_sender_leases SET expires_at=0 WHERE app_session_id=?').run(appSessionId);
  db.prepare('DELETE FROM cloud_sync_delivery WHERE app_session_id=?').run(appSessionId);
  db.prepare(`DELETE FROM cloud_sync_outbox_records WHERE snapshot_id IN
    (SELECT snapshot_id FROM cloud_sync_outbox WHERE app_session_id=? AND kind='replace')`).run(appSessionId);
  db.prepare(`UPDATE cloud_sync_outbox SET state='cancelled',frozen_json=NULL
    WHERE app_session_id=? AND kind='replace'`).run(appSessionId);
  collectUnreferencedRecords(db);
}
