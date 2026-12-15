import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { Message } from '@/types';

interface EventRow {id:string;app_session_id:string;generation_id:string;kind:'error'|'compact-failed';content:string;created_at:string}

export interface SessionRuntimeEvent {
  message: Message;
  generationId: string;
  kind: EventRow['kind'];
}

function display(row: EventRow): Message {
  return {id:row.id,session_id:row.app_session_id,role:row.kind==='error'?'error':'assistant',content:row.content,created_at:row.created_at,runtimeEventIds:[row.id]};
}

/** A failed attempt is a runtime event, never a model message or summary. */
export function recordCompactFailure(db:Database.Database,appSessionId:string,generationId:string,error:string,options:{attempt?:number;createdAt?:string}={}):void {
  // Attempt zero retains the legacy identity. Subsequent attempts get their
  // own stable keys, so settlement retries cannot duplicate a failure.
  const identity: (string|number)[] = [appSessionId,generationId,'compact-failed'];
  if (options.attempt !== undefined && options.attempt !== 0) identity.push(options.attempt);
  const id=`event:${createHash('sha256').update(JSON.stringify(identity)).digest('hex')}`;
  db.prepare("INSERT OR IGNORE INTO session_runtime_events VALUES (?,?,?,'compact-failed',?,?)")
    .run(id,appSessionId,generationId,JSON.stringify([{type:'compact',phase:'failed',error}]),options.createdAt??new Date().toISOString());
}

export function recordSessionError(db: Database.Database, appSessionId: string, generationId: string | number, content: string): Message {
  const id = `event:${createHash('sha256').update(JSON.stringify([appSessionId,String(generationId),'error'])).digest('hex')}`;
  db.prepare("INSERT OR IGNORE INTO session_runtime_events VALUES (?,?,?,'error',?,?)").run(id,appSessionId,String(generationId),content,new Date().toISOString());
  const row = db.prepare('SELECT * FROM session_runtime_events WHERE id=?').get(id) as EventRow | undefined;
  if (!row) throw new Error('Runtime event missing');
  return display(row);
}

export function readSessionEvents(db: Database.Database, appSessionId: string, generationId?: string): Message[] {
  return readSessionEventEntries(db, appSessionId, generationId).map(event => event.message);
}

export function readSessionEventEntries(db: Database.Database, appSessionId: string, generationId?: string): SessionRuntimeEvent[] {
  const rows=generationId===undefined
    ?db.prepare('SELECT * FROM session_runtime_events WHERE app_session_id=? ORDER BY created_at,rowid').all(appSessionId)
    :db.prepare('SELECT * FROM session_runtime_events WHERE app_session_id=? AND generation_id=? ORDER BY created_at,rowid').all(appSessionId,generationId);
  return (rows as EventRow[]).map(row => ({ message: display(row), generationId: row.generation_id, kind: row.kind }));
}
