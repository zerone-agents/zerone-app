import type Database from 'better-sqlite3';
import type { Message } from '@/types';
import { readAppHistorySnapshot } from './app-history';
import { prepareAppSessionAccess } from './first-access';
import { requireRecord } from './reads';

export interface ExportSourceMessage extends Message {
  /** Only set when the source is structured; JSON-looking user text stays text. */
  blocks?: unknown[];
  /** Internal provenance, including hidden calls. Never serialized into the export. */
  mcpToolResultIndices?: number[];
}

export interface SessionExportSnapshot {
  exportedAt: string;
  session: {
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    sdkSessionId: string | null;
    branchId: string | null;
    revision: number | null;
  };
  messages: ExportSourceMessage[];
}

/** Resolve each result before display filtering/grouping; IDs can repeat across turns. */
function readMcpToolResults(db: Database.Database, sid: string, bid: string): Map<string, number[]> {
  // Only minimum metadata leaves SQLite: hidden inputs and bodies are not read.
  // Effective records exclude stale revisions/branches, unlike the append-only log.
  const rows = db.prepare(`SELECT r.record_id, b.key AS block_index,
    json_extract(r.message_json,'$.role') AS role,
    json_extract(b.value,'$.type') AS type, json_extract(b.value,'$.id') AS call_id,
    json_extract(b.value,'$.name') AS name, json_extract(b.value,'$.tool_use_id') AS result_id
    FROM sdk_branch_effective e JOIN sdk_message_records r ON r.record_id=e.record_id
    JOIN json_each(CASE WHEN json_type(r.message_json,'$.content')='array'
      THEN json_extract(r.message_json,'$.content') ELSE '[]' END) b
    WHERE e.session_id=? AND e.branch_id=? AND r.kind='message' AND b.type='object'
      AND json_extract(b.value,'$.type') IN ('tool_use','tool_result')
    ORDER BY e.ordinal, b.key`).all(sid, bid) as {
      record_id: string; block_index: number; role: string; type: string;
      call_id: unknown; name: unknown; result_id: unknown;
    }[];
  const calls = new Map<string, boolean>();
  const results = new Map<string, number[]>();
  for (const row of rows) {
    if (row.type === 'tool_use' && row.role === 'assistant' && typeof row.call_id === 'string') {
      calls.set(row.call_id, typeof row.name === 'string' && row.name.startsWith('mcp__'));
    } else if (row.type === 'tool_result' && typeof row.result_id === 'string' && calls.get(row.result_id)) {
      const indices = results.get(row.record_id) ?? [];
      indices.push(row.block_index);
      results.set(row.record_id, indices);
    }
  }
  return results;
}

/** Export persisted current-branch history, never the compacted model context. */
export async function readSessionExport(db: Database.Database, appId: string): Promise<SessionExportSnapshot | null> {
  if (!db.prepare('SELECT 1 FROM chat_sessions WHERE id=?').get(appId)) return null;
  // Like opening a conversation, a legacy session may need its existing lazy
  // import first. After admission this path is read-only: no Agent or query.
  await prepareAppSessionAccess(db, appId);
  return db.transaction(() => {
    const session = db.prepare(`SELECT c.id,c.title,c.created_at AS createdAt,c.updated_at AS updatedAt,
      s.session_id AS sdkSessionId,s.current_branch_id AS branchId,s.transcript_revision AS revision
      FROM chat_sessions c LEFT JOIN sdk_sessions s
      ON s.session_id=c.sdk_session_id AND s.app_scope_id=c.id AND s.deleted_at IS NULL WHERE c.id=?`)
      .get(appId) as SessionExportSnapshot['session'] | undefined;
    if (!session) return null;
    const history = readAppHistorySnapshot(db, appId, { limit: Number.MAX_SAFE_INTEGER });
    if (!history) throw new Error('Export history is unavailable');
    const mcpResults = session.sdkSessionId && session.branchId
      ? readMcpToolResults(db, session.sdkSessionId, session.branchId) : new Map<string, number[]>();
    const messages: ExportSourceMessage[] = history.messages.map(message => {
      const source = message.sources?.[0];
      if (source) {
        const record = requireRecord(db, source.sessionId, source.recordId);
        if (message.sources?.length === 1 && !message.runtimeEventIds?.length
          && record.kind !== 'summary' && typeof record.message.content === 'string') {
          return message;
        }
      } else if (message.role !== 'assistant') {
        return message;
      }
      // Multi-record groups, structured SDK blocks, summaries and compact-failed
      // runtime events are serialized by the shared history projector.
      const blocks: unknown = JSON.parse(message.content);
      if (!Array.isArray(blocks)) throw new Error('Invalid structured export message');
      let offset = 0;
      const mcpToolResultIndices: number[] = [];
      for (const [sourceIndex, identity] of (message.sources ?? []).entries()) {
        const record = requireRecord(db, identity.sessionId, identity.recordId);
        // Runtime failures can be interleaved between SDK records. Their
        // blocks must not shift MCP provenance onto an unrelated block.
        offset = message.sourceBlockOffsets?.[sourceIndex] ?? offset;
        for (const index of mcpResults.get(identity.recordId) ?? []) mcpToolResultIndices.push(offset + index);
        // This mirrors projectRecordSnapshot: summaries and string content each
        // produce one block; structured records preserve their block positions.
        offset += record.kind === 'summary' || typeof record.message.content === 'string' ? 1 : record.message.content.length;
      }
      return { ...message, blocks, mcpToolResultIndices };
    });
    return { session, messages, exportedAt: new Date().toISOString() };
  })();
}
