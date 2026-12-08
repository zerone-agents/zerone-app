import type Database from 'better-sqlite3';

/** Only automatic compaction belongs inside the assistant work that produced it. */
export function readInlineCompactRecordIds(db: Database.Database, sessionId: string, branchId: string): Set<string> {
  const ids = db.prepare(`SELECT b.record_id FROM sdk_branch_records b
    JOIN sdk_message_records r ON r.record_id=b.record_id
    LEFT JOIN message_annotations a ON a.session_id=b.session_id AND a.branch_id=b.branch_id
      AND a.record_id=b.record_id AND a.message_id=r.message_id AND a.block_id=''
    WHERE b.session_id=? AND b.branch_id=? AND r.kind='summary' AND (
      json_extract(a.attributes_json,'$.inlineCompact')=1 OR EXISTS (
        SELECT 1 FROM sdk_generation_records g
        JOIN sdk_generation_records sibling ON sibling.app_session_id=g.app_session_id
          AND sibling.generation_id=g.generation_id AND sibling.session_id=g.session_id AND sibling.branch_id=g.branch_id
        JOIN sdk_message_records output ON output.record_id=sibling.record_id
        WHERE g.record_id=b.record_id AND output.kind='message'
          AND json_extract(output.message_json,'$.role')='assistant'
      ))`).pluck().all(sessionId, branchId) as string[];
  return new Set(ids);
}

/** Freeze only this display flag in the fork transaction. Source generation
 * references can disappear later without changing the surviving fork's layout. */
export function copyInlineCompactMarkers(db: Database.Database, sourceSessionId: string, sourceBranchId: string, targetSessionId: string, targetBranchId: string): void {
  const inlineIds = readInlineCompactRecordIds(db, sourceSessionId, sourceBranchId);
  const insert = db.prepare(`INSERT INTO message_annotations(session_id,branch_id,message_id,record_id,block_id,attributes_json)
    SELECT ?,?,r.message_id,r.record_id,'','{"inlineCompact":true}'
    FROM sdk_branch_records b JOIN sdk_message_records r ON r.record_id=b.record_id
    WHERE b.session_id=? AND b.branch_id=? AND b.record_id=?
    ON CONFLICT(session_id,branch_id,message_id,record_id,block_id)
    DO UPDATE SET attributes_json=json_set(message_annotations.attributes_json,'$.inlineCompact',json('true'))`);
  for (const id of inlineIds) insert.run(targetSessionId, targetBranchId, targetSessionId, targetBranchId, id);
}
