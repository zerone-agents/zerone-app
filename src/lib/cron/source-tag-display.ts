import type Database from 'better-sqlite3';

/**
 * The Cron owner executor prepends this exact two-line delivery envelope to
 * the task prompt. Keep the model-facing transcript intact and strip it only
 * from display projections of generations reliably bound to an owner Cron run.
 */
const CRON_SOURCE_PREFIX = /^\[Cron 定时任务 · [^\r\n]*\]\r?\n<cron_source origin="cron" task_id="[^"\r\n]*" execution_id="[^"\r\n]*" coalesced_count="\d+" scheduled_start="[^"\r\n]*" scheduled_end="[^"\r\n]*" \/>\r?\n\r?\n/;

export function stripCronSourcePrefixText(text: string): string {
  return text.replace(CRON_SOURCE_PREFIX, '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function stripBlockPrefixes(blocks: unknown[]): { blocks: unknown[]; changed: boolean } {
  let changed = false;
  let checkedText = false;
  const next = blocks.map(block => {
    if (checkedText || !isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') return block;
    checkedText = true;
    const text = stripCronSourcePrefixText(block.text);
    if (text === block.text) return block;
    changed = true;
    return { ...block, text };
  });
  return { blocks: next, changed };
}

/** Supports raw string SDK content and JSON/array block content used by input recovery. */
export function stripCronSourcePrefixFromContent<T>(content: T): T {
  if (typeof content === 'string') {
    const direct = stripCronSourcePrefixText(content);
    if (direct !== content) return direct as T;
    if (!content.startsWith('[')) return content;
    try {
      const blocks: unknown = JSON.parse(content);
      if (!Array.isArray(blocks)) return content;
      const result = stripBlockPrefixes(blocks);
      return (result.changed ? JSON.stringify(result.blocks) : content) as T;
    } catch {
      return content;
    }
  }
  if (Array.isArray(content)) {
    const result = stripBlockPrefixes(content);
    return (result.changed ? result.blocks : content) as T;
  }
  return content;
}

function hasCronOwnershipTables(db: Database.Database): boolean {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='cron_executions'`).get()
    && !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='cron_tasks'`).get();
}

function chunks<T>(items: T[], size = 400): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
}

/** Resolve only generations with origin_kind='cron' AND a matching owner task execution binding. */
export function readCronOwnedGenerationIds(
  db: Database.Database, appId: string, generationIds: string[],
): Set<string> {
  const owned = new Set<string>();
  if (!generationIds.length || !hasCronOwnershipTables(db)) return owned;
  const statement = db.prepare(`SELECT DISTINCT g.generation_id
    FROM stream_generations g
    JOIN cron_executions e ON e.session_id = g.session_id AND e.generation_id = g.generation_id
    JOIN cron_tasks t ON t.id = e.cron_task_id AND t.owner_session_id = g.session_id
    WHERE g.session_id = ? AND g.origin_kind = 'cron'
      AND g.generation_id IN (${generationIds.map(() => '?').join(',')})`);
  for (const group of chunks(generationIds)) {
    for (const id of statement.pluck().all(appId, ...group) as string[]) owned.add(id);
  }
  return owned;
}

/** Resolve user records certified by a reliably bound Cron generation. */
export function readCronOwnedRecordIds(
  db: Database.Database, appId: string, sdkSessionId: string, recordIds: string[],
): Set<string> {
  const owned = new Set<string>();
  if (!recordIds.length || !hasCronOwnershipTables(db)) return owned;
  const statement = db.prepare(`SELECT DISTINCT gr.record_id
    FROM sdk_generation_records gr
    JOIN stream_generations g ON g.session_id = gr.app_session_id AND g.generation_id = gr.generation_id
    JOIN cron_executions e ON e.session_id = g.session_id AND e.generation_id = g.generation_id
    JOIN cron_tasks t ON t.id = e.cron_task_id AND t.owner_session_id = g.session_id
    WHERE gr.app_session_id = ? AND gr.session_id = ? AND g.origin_kind = 'cron'
      AND gr.record_id IN (${recordIds.map(() => '?').join(',')})`);
  for (const group of chunks(recordIds)) {
    for (const id of statement.pluck().all(appId, sdkSessionId, ...group) as string[]) owned.add(id);
  }
  return owned;
}
