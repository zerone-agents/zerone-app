import type Database from 'better-sqlite3';
import { withSyncChanges } from './changes';

/** Runtime status/error is transient and deliberately absent from sync metadata. */
const columns = `title,created_at,updated_at,model,model_selection_id,effort,system_prompt,
  working_directory,sdk_session_id,project_name,status,mode,provider_name,provider_id,sdk_cwd,
  permission_profile,agent_id,hidden,workspace_directory,is_user_bound,pinned`;

export function withSessionMetadata<T>(db: Database.Database, id: string, write: () => T): T {
  return withSyncChanges(db, changes => {
    const read = () => db.prepare(`SELECT ${columns} FROM chat_sessions WHERE id=?`).get(id);
    const before = JSON.stringify(read());
    const result = write();
    if (before !== JSON.stringify(read())) changes.touch(id);
    return result;
  });
}
