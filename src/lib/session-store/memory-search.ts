import type Database from 'better-sqlite3';
import type { MemorySearchResult } from '../memory/types';
import { assertSessionStoreReady } from './cutover';

export function searchMemoryHistory(db: Database.Database, query: string, options: {
  limit?: number; offset?: number; dateFrom?: string; dateTo?: string;
} = {}): MemorySearchResult[] {
  assertSessionStoreReady(db);
  const term = query.trim();
  if (!term) throw new Error('Search query cannot be empty.');
  const limit = options.limit ?? 10;
  const offset = options.offset ?? 0;
  if (!Number.isSafeInteger(limit) || limit < 0 || !Number.isSafeInteger(offset) || offset < 0) {
    throw new RangeError('Invalid search pagination');
  }
  if (limit === 0) return [];
  const dates: string[] = [];
  const params: string[] = [];
  if (options.dateFrom) { dates.push('r.created_at >= ?'); params.push(options.dateFrom); }
  if (options.dateTo) { dates.push('r.created_at <= ?'); params.push(options.dateTo); }
  const run = (fts: boolean, pageLimit = limit, pageOffset = offset) => db.prepare(`
    SELECT r.record_id AS messageId, f.content AS content, app.id AS sessionId,
      json_extract(r.message_json,'$.role') AS role, r.created_at AS createdAt
    FROM sdk_history_search f
    JOIN sdk_message_records r ON r.record_id=f.record_id
    JOIN sdk_branch_effective e ON e.record_id=r.record_id
    JOIN sdk_sessions s ON s.session_id=e.session_id AND s.current_branch_id=e.branch_id
    JOIN chat_sessions app ON app.sdk_session_id=s.session_id AND app.id=s.app_scope_id
    WHERE ${fts ? 'sdk_history_search MATCH ?' : 'instr(f.content, ?) > 0'}
      AND app.hidden=0 AND app.status='active' AND s.deleted_at IS NULL AND r.kind='message'
      AND json_extract(r.message_json,'$.role') IN ('user','assistant')
      ${dates.length ? `AND ${dates.join(' AND ')}` : ''}
      AND NOT EXISTS (SELECT 1 FROM message_annotations a WHERE a.session_id=s.session_id
        AND a.branch_id=e.branch_id AND a.record_id=r.record_id AND a.message_id=r.message_id
        AND a.block_id='' AND json_extract(a.attributes_json,'$.hidden')=1)
    ORDER BY ${fts ? 'rank,' : ''} r.created_at DESC, r.record_id ASC, app.id ASC
    LIMIT ? OFFSET ?`).all(term, ...params, pageLimit, pageOffset) as MemorySearchResult[];
  try {
    const hits = run(true);
    // An exhausted FTS page must not restart pagination in literal mode.
    if (hits.length || (offset > 0 && run(true, 1, 0).length)) return hits;
  } catch (error) {
    if (!(error instanceof Error) || !/fts5.*(?:syntax|parser)|syntax error near|unterminated string|no such column/i.test(error.message)) throw error;
  }
  return run(false);
}
