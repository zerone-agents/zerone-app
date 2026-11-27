import type Database from 'better-sqlite3';
import type { MessageIdentity } from './types';
import { searchTextSql } from './search-text';

export function rebuildHistorySearch(db: Database.Database): void {
  db.transaction(() => {
    db.exec(`DELETE FROM sdk_history_search; INSERT INTO sdk_history_search(record_id,content) SELECT record_id,${searchTextSql('message_json')} FROM sdk_message_records`);
  }).immediate();
}

export function searchHistory(db: Database.Database, appSessionId: string, query: string): Array<{ identity: MessageIdentity }> {
  if (!query.trim()) return [];
  const rows = db.prepare(`SELECT s.session_id,e.branch_id,r.message_id,r.record_id FROM sdk_history_search f
    JOIN sdk_message_records r ON r.record_id=f.record_id
    JOIN sdk_branch_effective e ON e.record_id=r.record_id
    JOIN sdk_sessions s ON s.session_id=e.session_id AND s.current_branch_id=e.branch_id
    JOIN chat_sessions app ON app.id=s.app_scope_id AND app.sdk_session_id=s.session_id
    WHERE s.app_scope_id=? AND s.deleted_at IS NULL AND sdk_history_search MATCH ?
    AND NOT EXISTS (SELECT 1 FROM message_annotations a
      WHERE a.session_id=s.session_id AND a.branch_id=e.branch_id
        AND a.message_id=r.message_id AND a.record_id=r.record_id AND a.block_id=''
        AND json_extract(a.attributes_json,'$.hidden')=1)
    ORDER BY s.session_id,e.ordinal`).all(appSessionId, `"${query.trim().replaceAll('"','""')}"`) as { session_id:string; branch_id:string; message_id:string; record_id:string }[];
  return rows.map(row => ({ identity: { sessionId:row.session_id,branchId:row.branch_id,messageId:row.message_id,recordId:row.record_id } }));
}
