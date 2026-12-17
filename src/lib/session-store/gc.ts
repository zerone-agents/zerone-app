import type Database from 'better-sqlite3';

export function collectUnreferencedRecords(db: Database.Database): void {
  db.exec(`DELETE FROM sdk_message_records WHERE
    NOT EXISTS (SELECT 1 FROM sdk_branch_records b WHERE b.record_id=sdk_message_records.record_id)
    AND NOT EXISTS (SELECT 1 FROM sdk_branch_effective e WHERE e.record_id=sdk_message_records.record_id)
    AND NOT EXISTS (SELECT 1 FROM sdk_context_refs c WHERE c.record_id=sdk_message_records.record_id)
    AND NOT EXISTS (SELECT 1 FROM sdk_context_segments s WHERE s.summary_record_id=sdk_message_records.record_id)
    AND NOT EXISTS (SELECT 1 FROM sdk_generation_records g WHERE g.record_id=sdk_message_records.record_id)`);
}
