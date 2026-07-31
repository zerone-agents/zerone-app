import { getDb } from './connection';

export interface SessionSearchResult {
  sessionId: string;
  title: string;
  workingDirectory: string;
  projectName: string;
  updatedAt: string;
  messageId: string | null;
  snippet: string;
  matchCount: number;
  titleMatch: boolean;
}

export interface MessageSearchResult {
  messageId: string;
  rowid: number;
  content: string;
  role: string;
  createdAt: string;
}

export interface SearchIndexStatus {
  status: 'ready' | 'building' | 'failed';
  processed: number;
  total: number;
}

export function getSessionSearchIndexStatus(): SearchIndexStatus {
  const row = getDb().prepare(`
    SELECT status, processed, total FROM search_index_state WHERE name = 'session_messages'
  `).get() as SearchIndexStatus | undefined;
  return row ?? { status: 'ready', processed: 0, total: 0 };
}

function literalPattern(query: string): string {
  return `%${query.toLocaleLowerCase()}%`;
}

export function searchActiveSessions(
  rawQuery: string,
  options: { limit?: number; cursor?: string; workingDirectory?: string } = {},
): { results: SessionSearchResult[]; nextCursor: string | null } {
  const db = getDb();
  const query = rawQuery.trim();
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 50);
  const offset = Math.max(Number.parseInt(options.cursor ?? '0', 10) || 0, 0);
  const workspaceClause = options.workingDirectory ? ' AND cs.working_directory = ?' : '';
  const workspaceParams = options.workingDirectory ? [options.workingDirectory] : [];

  if (!query) {
    const rows = db.prepare(`
      SELECT cs.id AS session_id, cs.title, cs.working_directory, cs.project_name, cs.updated_at
      FROM chat_sessions cs
      WHERE cs.status = 'active' AND cs.hidden = 0${workspaceClause}
      ORDER BY cs.updated_at DESC, cs.id ASC
      LIMIT ? OFFSET ?
    `).all(...workspaceParams, Math.min(limit, 10), offset) as Array<Record<string, string>>;
    const results = rows.map((row) => ({
      sessionId: row.session_id,
      title: row.title,
      workingDirectory: row.working_directory,
      projectName: row.project_name,
      updatedAt: row.updated_at,
      messageId: null,
      snippet: '',
      matchCount: 0,
      titleMatch: false,
    }));
    return { results, nextCursor: results.length === Math.min(limit, 10) ? String(offset + results.length) : null };
  }

  const pattern = literalPattern(query);
  const rows = db.prepare(`
    WITH message_matches AS (
      SELECT
        mt.session_id,
        COUNT(*) AS match_count,
        (
          SELECT mt2.message_id
          FROM message_texts mt2
          JOIN messages m2 ON m2.id = mt2.message_id
          WHERE mt2.session_id = mt.session_id
            AND m2.hidden = 0
            AND m2.role IN ('user', 'assistant')
            AND lower(mt2.clean_text) LIKE ?
          ORDER BY m2.created_at DESC, m2.rowid DESC
          LIMIT 1
        ) AS best_message_id
      FROM message_texts mt
      JOIN messages m ON m.id = mt.message_id
      WHERE m.hidden = 0
        AND m.role IN ('user', 'assistant')
        AND lower(mt.clean_text) LIKE ?
      GROUP BY mt.session_id
    )
    SELECT
      cs.id AS session_id,
      cs.title,
      cs.working_directory,
      cs.project_name,
      cs.updated_at,
      mm.best_message_id,
      COALESCE(mm.match_count, 0) AS match_count,
      CASE WHEN lower(cs.title) LIKE ? THEN 1 ELSE 0 END AS title_match,
      COALESCE(mt.clean_text, '') AS snippet
    FROM chat_sessions cs
    LEFT JOIN message_matches mm ON mm.session_id = cs.id
    LEFT JOIN message_texts mt ON mt.message_id = mm.best_message_id
    WHERE cs.status = 'active'
      AND cs.hidden = 0
      AND (lower(cs.title) LIKE ? OR mm.session_id IS NOT NULL)
      ${workspaceClause}
    ORDER BY
      title_match DESC,
      CASE WHEN lower(cs.title) = ? THEN 0 WHEN lower(cs.title) LIKE ? THEN 1 ELSE 2 END,
      match_count DESC,
      cs.updated_at DESC,
      cs.id ASC
    LIMIT ? OFFSET ?
  `).all(
    pattern,
    pattern,
    pattern,
    pattern,
    ...workspaceParams,
    query.toLocaleLowerCase(),
    `${query.toLocaleLowerCase()}%`,
    limit,
    offset,
  ) as Array<Record<string, string | number | null>>;

  const results = rows.map((row) => ({
    sessionId: String(row.session_id),
    title: String(row.title),
    workingDirectory: String(row.working_directory ?? ''),
    projectName: String(row.project_name ?? ''),
    updatedAt: String(row.updated_at),
    messageId: row.best_message_id ? String(row.best_message_id) : null,
    snippet: String(row.snippet ?? ''),
    matchCount: Number(row.match_count),
    titleMatch: Number(row.title_match) === 1,
  }));
  return { results, nextCursor: results.length === limit ? String(offset + results.length) : null };
}

export function searchSessionMessages(
  sessionId: string,
  rawQuery: string,
  options: { limit?: number; cursor?: string } = {},
): { results: MessageSearchResult[]; total: number; nextCursor: string | null } {
  const db = getDb();
  const query = rawQuery.trim();
  if (!query) return { results: [], total: 0, nextCursor: null };
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 100);
  const offset = Math.max(Number.parseInt(options.cursor ?? '0', 10) || 0, 0);
  const pattern = literalPattern(query);
  const where = `
    mt.session_id = ?
    AND m.hidden = 0
    AND m.role IN ('user', 'assistant')
    AND lower(mt.clean_text) LIKE ?
  `;
  const total = (db.prepare(`
    SELECT COUNT(*) AS count
    FROM message_texts mt JOIN messages m ON m.id = mt.message_id
    WHERE ${where}
  `).get(sessionId, pattern) as { count: number }).count;
  const rows = db.prepare(`
    SELECT mt.message_id, m.rowid, mt.clean_text, m.role, m.created_at
    FROM message_texts mt JOIN messages m ON m.id = mt.message_id
    WHERE ${where}
    ORDER BY m.rowid ASC
    LIMIT ? OFFSET ?
  `).all(sessionId, pattern, limit, offset) as Array<{
    message_id: string; rowid: number; clean_text: string; role: string; created_at: string;
  }>;
  const results = rows.map((row) => ({
    messageId: row.message_id,
    rowid: row.rowid,
    content: row.clean_text,
    role: row.role,
    createdAt: row.created_at,
  }));
  return { results, total, nextCursor: offset + results.length < total ? String(offset + results.length) : null };
}

export function getMessagesAround(
  sessionId: string,
  messageId: string,
  radius = 30,
) {
  const db = getDb();
  const target = db.prepare(
    'SELECT rowid FROM messages WHERE id = ? AND session_id = ? AND hidden = 0',
  ).get(messageId, sessionId) as { rowid: number } | undefined;
  if (!target) return null;
  const messages = db.prepare(`
    SELECT *, rowid AS _rowid
    FROM messages
    WHERE session_id = ? AND rowid BETWEEN ? AND ?
    ORDER BY rowid ASC
  `).all(sessionId, Math.max(1, target.rowid - radius), target.rowid + radius);
  const earlier = db.prepare(
    'SELECT 1 FROM messages WHERE session_id = ? AND rowid < ? LIMIT 1',
  ).get(sessionId, Math.max(1, target.rowid - radius));
  return { messages, hasMore: Boolean(earlier), targetRowid: target.rowid };
}
