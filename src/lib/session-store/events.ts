import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { Message } from '@/types';

interface EventRow {id:string;app_session_id:string;kind:'error'|'compact-failed';content:string;created_at:string}
function display(row: EventRow): Message {
  return {id:row.id,session_id:row.app_session_id,role:row.kind==='error'?'error':'assistant',content:row.content,created_at:row.created_at};
}

/** A failed attempt is a runtime event, never a model message or summary. */
export function recordCompactFailure(db:Database.Database,appSessionId:string,generationId:string,error:string):void {
  const id=`event:${createHash('sha256').update(JSON.stringify([appSessionId,generationId,'compact-failed'])).digest('hex')}`;
  db.prepare("INSERT OR IGNORE INTO session_runtime_events VALUES (?,?,?,'compact-failed',?,?)")
    .run(id,appSessionId,generationId,JSON.stringify([{type:'compact',phase:'failed',error}]),new Date().toISOString());
}

export function recordSessionError(db: Database.Database, appSessionId: string, generationId: string | number, content: string): Message {
  const id = `event:${createHash('sha256').update(JSON.stringify([appSessionId,String(generationId),'error'])).digest('hex')}`;
  db.prepare("INSERT OR IGNORE INTO session_runtime_events VALUES (?,?,?,'error',?,?)").run(id,appSessionId,String(generationId),content,new Date().toISOString());
  const row = db.prepare('SELECT * FROM session_runtime_events WHERE id=?').get(id) as EventRow | undefined;
  if (!row) throw new Error('Runtime event missing');
  return display(row);
}

export function readSessionEvents(db: Database.Database, appSessionId: string, generationId?: string): Message[] {
  const rows=generationId===undefined
    ?db.prepare('SELECT * FROM session_runtime_events WHERE app_session_id=? ORDER BY created_at,id').all(appSessionId)
    :db.prepare('SELECT * FROM session_runtime_events WHERE app_session_id=? AND generation_id=? ORDER BY created_at,id').all(appSessionId,generationId);
  return (rows as EventRow[]).map(display);
}
