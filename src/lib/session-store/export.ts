import type Database from 'better-sqlite3';
import type { Message } from '@/types';
import { readAppHistorySnapshot } from './app-history';
import { prepareAppSessionAccess } from './first-access';
import { requireRecord } from './reads';

export interface ExportSourceMessage extends Message {
  /** Only set when the source is structured; JSON-looking user text stays text. */
  blocks?: unknown[];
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
    const messages: ExportSourceMessage[] = history.messages.map(message => {
      const source = message.sources?.[0];
      if (source) {
        const record = requireRecord(db, source.sessionId, source.recordId);
        if (message.sources?.length === 1 && record.kind !== 'summary' && typeof record.message.content === 'string') {
          return message;
        }
      } else if (message.role !== 'assistant') {
        return message;
      }
      // Multi-record groups, structured SDK blocks, summaries and compact-failed
      // runtime events are serialized by the shared history projector.
      const blocks: unknown = JSON.parse(message.content);
      if (!Array.isArray(blocks)) throw new Error('Invalid structured export message');
      return { ...message, blocks };
    });
    return { session, messages, exportedAt: new Date().toISOString() };
  })();
}
