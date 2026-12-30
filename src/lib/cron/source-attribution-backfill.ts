import type Database from 'better-sqlite3';

/**
 * Upgrade-time backfill of durable Cron display attribution. Only rows whose
 * legacy evidence is still complete are marked: origin_kind='cron' generation
 * joined to its cron_executions generation/session binding and owning
 * cron_tasks.owner_session_id, then annotated from the recorded input receipt.
 * Old data that already lost that evidence stays unmarked (tags preserved).
 * Idempotent; safe on fresh/minimal schemas that lack these tables/columns.
 */
export function backfillCronSourceAttribution(db: Database.Database): void {
  const tables = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all() as string[],
  );
  for (const table of [
    'stream_generations', 'cron_executions', 'cron_tasks',
    'session_input_receipts', 'sdk_generation_records', 'message_annotations',
    'chat_sessions', 'sdk_sessions',
  ]) {
    if (!tables.has(table)) return;
  }
  const generationColumns = db.prepare('PRAGMA table_info(stream_generations)').all() as Array<{ name: string }>;
  if (!generationColumns.some(column => column.name === 'cron_source_attributed')) return;

  db.transaction(() => {
    db.prepare(`UPDATE stream_generations
      SET cron_source_attributed = 1
      WHERE cron_source_attributed = 0 AND origin_kind = 'cron'
        AND EXISTS (
          SELECT 1 FROM cron_executions e
          JOIN cron_tasks t ON t.id = e.cron_task_id
          WHERE e.session_id = stream_generations.session_id
            AND e.generation_id = stream_generations.generation_id
            AND t.owner_session_id = stream_generations.session_id
        )`).run();
    db.prepare(`INSERT INTO message_annotations(session_id,branch_id,message_id,record_id,block_id,attributes_json)
      SELECT c.sdk_session_id,
             COALESCE(gr.branch_id, s.current_branch_id, 'main'),
             r.message_id, r.record_id, '',
             json_object('cronSource', true)
      FROM session_input_receipts r
      JOIN stream_generations g
        ON g.session_id = r.app_session_id AND g.generation_id = r.generation_id
      JOIN chat_sessions c ON c.id = r.app_session_id
      LEFT JOIN sdk_sessions s ON s.session_id = c.sdk_session_id
      LEFT JOIN sdk_generation_records gr
        ON gr.app_session_id = r.app_session_id
       AND gr.generation_id = r.generation_id
       AND gr.record_id = r.record_id
       AND gr.session_id = c.sdk_session_id
      WHERE g.cron_source_attributed = 1
        AND c.sdk_session_id IS NOT NULL AND c.sdk_session_id != ''
      ON CONFLICT(session_id,branch_id,message_id,record_id,block_id)
      DO UPDATE SET attributes_json = json_set(message_annotations.attributes_json, '$.cronSource', json('true'))`).run();
  }).immediate();
}
