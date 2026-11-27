import type Database from 'better-sqlite3';

/** Shared by SDK deletion and pin release; never removes a record still in use. */
export function collectUnreferencedRecords(db: Database.Database): void {
  const pins = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cloud_sync_outbox_records'").get();
  db.exec(`DELETE FROM sdk_message_records WHERE
    NOT EXISTS (SELECT 1 FROM sdk_branch_records b WHERE b.record_id=sdk_message_records.record_id)
    AND NOT EXISTS (SELECT 1 FROM sdk_branch_effective e WHERE e.record_id=sdk_message_records.record_id)
    AND NOT EXISTS (SELECT 1 FROM sdk_context_refs c WHERE c.record_id=sdk_message_records.record_id)
    AND NOT EXISTS (SELECT 1 FROM sdk_context_segments s WHERE s.summary_record_id=sdk_message_records.record_id)
    AND NOT EXISTS (SELECT 1 FROM sdk_generation_records g WHERE g.record_id=sdk_message_records.record_id)
    ${pins ? 'AND NOT EXISTS (SELECT 1 FROM cloud_sync_outbox_records p WHERE p.record_id=sdk_message_records.record_id)' : ''}`);
}
