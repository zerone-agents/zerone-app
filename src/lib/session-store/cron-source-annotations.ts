import type Database from 'better-sqlite3';

export const CRON_SOURCE_ATTRIBUTE_KEY = 'cronSource';

export function hasCronSourceGenerationColumn(db: Database.Database): boolean {
  try {
    return (db.prepare('PRAGMA table_info(stream_generations)').all() as Array<{ name: string }>)
      .some(column => column.name === 'cron_source_attributed');
  } catch {
    return false;
  }
}

/** Set only by trusted Cron registration CAS, never by prompt text. */
export function isCronSourceAttributedGeneration(
  db: Database.Database, appSessionId: string, generationId: string,
): boolean {
  if (!hasCronSourceGenerationColumn(db)) return false;
  return !!db.prepare(`SELECT 1 FROM stream_generations
    WHERE session_id=? AND generation_id=? AND cron_source_attributed=1`)
    .get(appSessionId, generationId);
}

/** Persist the display marker on the immutable user record itself (merges other keys). */
export function markCronSourceRecordAnnotation(
  db: Database.Database, sdkSessionId: string, branchId: string, messageId: string, recordId: string,
): void {
  db.prepare(`INSERT INTO message_annotations(session_id,branch_id,message_id,record_id,block_id,attributes_json)
    VALUES (?,?,?,?,'',json_object('${CRON_SOURCE_ATTRIBUTE_KEY}',json('true')))
    ON CONFLICT(session_id,branch_id,message_id,record_id,block_id)
    DO UPDATE SET attributes_json=json_set(message_annotations.attributes_json,'$.${CRON_SOURCE_ATTRIBUTE_KEY}',json('true'))`)
    .run(sdkSessionId, branchId, messageId, recordId);
}

export function readCronSourceMarkedRecordIds(
  db: Database.Database, sdkSessionId: string, recordIds: string[],
): Set<string> {
  const marked = new Set<string>();
  if (!recordIds.length) return marked;
  for (let index = 0; index < recordIds.length; index += 400) {
    const group = recordIds.slice(index, index + 400);
    const rows = db.prepare(`SELECT record_id FROM message_annotations
      WHERE session_id=? AND block_id='' AND json_extract(attributes_json,'$.${CRON_SOURCE_ATTRIBUTE_KEY}')=1
        AND record_id IN (${group.map(() => '?').join(',')})`)
      .pluck().all(sdkSessionId, ...group) as string[];
    for (const id of rows) marked.add(id);
  }
  return marked;
}

/** Carry the internal display marker into fork / rollback copies in the same transaction. */
export function copyCronSourceMarkers(
  db: Database.Database, sourceSessionId: string, sourceBranchId: string,
  targetSessionId: string, targetBranchId: string,
): void {
  db.prepare(`INSERT INTO message_annotations(session_id,branch_id,message_id,record_id,block_id,attributes_json)
    SELECT ?,?,a.message_id,a.record_id,'',json_object('${CRON_SOURCE_ATTRIBUTE_KEY}',json('true'))
    FROM message_annotations a
    WHERE a.session_id=? AND a.branch_id=? AND a.block_id=''
      AND json_extract(a.attributes_json,'$.${CRON_SOURCE_ATTRIBUTE_KEY}')=1
    ON CONFLICT(session_id,branch_id,message_id,record_id,block_id)
    DO UPDATE SET attributes_json=json_set(message_annotations.attributes_json,'$.${CRON_SOURCE_ATTRIBUTE_KEY}',json('true'))`)
    .run(targetSessionId, targetBranchId, sourceSessionId, sourceBranchId);
}
