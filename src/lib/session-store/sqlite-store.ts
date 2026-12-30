import type Database from 'better-sqlite3';
import {
  assertIntentShape, fingerprintOperation, canonicalJSON, OperationConflictError, OwnershipMismatchError, SessionConflictError,
  SessionDataInvalidError, WriteNotAuthorizedError,
  type SessionStore, type PreparedOperation, type OperationIntent, type SessionOwnership,
  type CommitEntryOpts, type OperationReceipt,
} from '@zerone-agent/agent-sdk/store';
import { readSessionRow, readState, reachableRecord, readRecord, requireBranch, requireRecord } from './reads';
import { applyChangeSetSQL, deleteSessionData } from './apply';
import { deduplicate, lookupReceipt, saveReceipt, recycleReceipts } from './receipts';
import { assertSessionStoreReady } from './cutover';
import { assertRootAuthorization } from './leases';
import type { ForkAttemptAuthorization } from './types';
import { withSessionWrite } from './origins';
import { activateImportManifest } from './import-manifest';
import { isCronSourceAttributedGeneration, markCronSourceRecordAnnotation } from './cron-source-annotations';

const forkBindings=new WeakMap<SessionStore,(attempt:ForkAttemptAuthorization)=>SessionStore>();
const snapshotReaders=new WeakMap<SessionStore,(sid:string,bid:string)=>{state:NonNullable<ReturnType<typeof readState>>;branch:ReturnType<typeof requireBranch>['branch'];records:Map<string,ReturnType<typeof requireRecord>>}>();

export function readBranchSnapshot(store:SessionStore,sid:string,bid:string){
  const read=snapshotReaders.get(store);
  if(!read) throw new Error('operation requires SQLite snapshot reader');
  return read(sid,bid);
}
export function bindSQLiteForkAttempt(store:SessionStore,attempt:ForkAttemptAuthorization):SessionStore {
  const bind=forkBindings.get(store);if(!bind) throw new Error('operation requires SQLite store');
  return bind(structuredClone(attempt));
}

export interface SQLiteStoreOptions {
  now:()=>number;
  authorization:'required'|'test-disabled';
  receiptRetentionMs:number;
}

function validate(sid:string,p:PreparedOperation):void {
  if(p.sessionId!==sid||!p.operationId) throw new SessionDataInvalidError(sid,'operation identity mismatch');
  const premise='expectedRevision' in p?{expectedRevision:p.expectedRevision}:{};
  const intent=(p.kind==='register'||p.kind==='save-todos'||p.kind==='delete')
    ?{...p.payload,kind:p.kind,...premise}:{kind:p.kind,changeSet:p.payload,...premise};
  assertIntentShape(sid,intent as OperationIntent);
  if('expectedRevision' in p && p.expectedRevision!==null && (!Number.isSafeInteger(p.expectedRevision)||p.expectedRevision<0)) throw new SessionDataInvalidError(sid,'invalid expectedRevision');
  if(fingerprintOperation(sid,p.kind,p.payload,'expectedRevision' in p?p.expectedRevision:undefined)!==p.fingerprint) throw new SessionDataInvalidError(sid,'fingerprint mismatch');
}

function ownershipFor(db:Database.Database,p:PreparedOperation):SessionOwnership {
  const row=readSessionRow(db,p.sessionId);
  const supplied='ownership' in p.payload?p.payload.ownership:undefined;
  const stored=row?{rootSessionId:row.root_session_id,...(row.parent_session_id?{parentSessionId:row.parent_session_id}:{}),...(row.parent_tool_use_id?{parentToolUseId:row.parent_tool_use_id}:{})}:undefined;
  if(stored && supplied && (stored.rootSessionId!==supplied.rootSessionId || stored.parentSessionId!==supplied.parentSessionId || stored.parentToolUseId!==supplied.parentToolUseId)) throw new OwnershipMismatchError('session ownership is immutable');
  return stored??supplied??{rootSessionId:p.sessionId};
}

function checkAncestors(db:Database.Database,sid:string,o:SessionOwnership):void {
  const visited=new Set<string>([sid]);
  for(let parent=o.parentSessionId;parent;){
    if(visited.has(parent)) throw new OwnershipMismatchError('cyclic ownership');
    visited.add(parent);
    const row=readSessionRow(db,parent);
    if(!row||row.deleted_at) throw new WriteNotAuthorizedError('ancestor must be registered and not deleted');
    if(row.root_session_id!==o.rootSessionId) throw new OwnershipMismatchError('ancestor root mismatch');
    parent=row.parent_session_id??undefined;
  }
  if(o.rootSessionId!==sid){
    const root=readSessionRow(db,o.rootSessionId);
    if(!root||root.deleted_at) throw new WriteNotAuthorizedError('root must be registered and not deleted');
  }
}

function ensureRow(db:Database.Database,p:PreparedOperation,o:SessionOwnership,now:string):void {
  if(readSessionRow(db,p.sessionId)) return;
  const binding=db.prepare('SELECT app_session_id FROM sdk_session_bindings WHERE session_id=? OR session_id=? ORDER BY session_id=? DESC LIMIT 1').get(p.sessionId,o.rootSessionId,p.sessionId) as {app_session_id:string}|undefined;
  const metadata={id:p.sessionId,cwd:'',model:'',createdAt:now,updatedAt:now,messageCount:0};
  db.prepare('INSERT INTO sdk_sessions (session_id,app_scope_id,root_session_id,parent_session_id,parent_tool_use_id,metadata_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(p.sessionId,binding?.app_session_id??p.sessionId,o.rootSessionId,o.parentSessionId??null,o.parentToolUseId??null,JSON.stringify(metadata),now,now);
}

export function createSQLiteSessionStore(db:Database.Database,options:SQLiteStoreOptions):SessionStore {
  return createStore(db,{...options});
}

function createStore(db:Database.Database,options:SQLiteStoreOptions,forkAttempt?:ForkAttemptAuthorization):SessionStore {
  if(options.authorization==='test-disabled' && process.env.NODE_ENV!=='test') throw new Error('test-disabled authorization is restricted to tests');
  const snapshot=<T>(read:()=>T):T=>db.transaction(read)();
  async function write(sid:string,input:PreparedOperation,entry:'commit'|'save-todos'|'delete',opts?:CommitEntryOpts):Promise<OperationReceipt>{
    const p=structuredClone(input);
    const auth=structuredClone(opts?.auth??p.auth);
    validate(sid,p);
    if((entry==='save-todos'&&p.kind!=='save-todos')||(entry==='delete'&&p.kind!=='delete')||(entry==='commit'&&(p.kind==='delete'||p.kind==='save-todos'))) throw new SessionDataInvalidError(sid,'wrong commit entry');
    return withSessionWrite(db,changes=>{
      const existing=deduplicate(db,p);if(existing) return existing;
      const nowMs=options.now(),now=new Date(nowMs).toISOString();
      const row=readSessionRow(db,sid),ownership=ownershipFor(db,p);
      const scope=row?.app_scope_id??(db.prepare('SELECT app_session_id FROM sdk_session_bindings WHERE session_id=?').pluck().get(ownership.rootSessionId) as string|undefined);
      if(p.kind!=='delete'&&scope&&db.prepare('SELECT 1 FROM sdk_deleted_scopes WHERE app_scope_id=?').get(scope)) throw new WriteNotAuthorizedError('App scope deleted or deleting');
      if(options.authorization==='required'){
        assertSessionStoreReady(db);
        if(!db.prepare('SELECT 1 FROM sdk_session_bindings WHERE session_id=? AND root_session_id=?').get(ownership.rootSessionId,ownership.rootSessionId)) throw new WriteNotAuthorizedError('fencing: root binding required');
        assertRootAuthorization(db,ownership.rootSessionId,auth,nowMs);
        if(p.kind==='fork'){
          if(!forkAttempt) throw new WriteNotAuthorizedError('fencing: fork requires operation-bound dual authorization');
          const cs=p.payload;
          if(cs.kind!=='fork'||forkAttempt.operationId!==p.operationId||forkAttempt.fingerprint!==p.fingerprint||forkAttempt.sourceSessionId!==cs.source.sessionId||forkAttempt.targetSessionId!==sid||forkAttempt.target.rootSessionId!==ownership.rootSessionId) throw new WriteNotAuthorizedError('fencing: fork attempt identity mismatch');
          const source=readSessionRow(db,cs.source.sessionId);
          if(source?.root_session_id!==forkAttempt.source.rootSessionId) throw new WriteNotAuthorizedError('fencing: source root mismatch');
          const targetAuth=forkAttempt.target.auth;
          if(!auth||auth.ownerId!==targetAuth.ownerId||auth.epoch!==targetAuth.epoch||auth.leaseToken!==targetAuth.leaseToken) throw new WriteNotAuthorizedError('fencing: target authorization differs from attempt');
          assertRootAuthorization(db,forkAttempt.source.rootSessionId,forkAttempt.source.auth,nowMs);
        }
      }
      if(row?.deleted_at && p.kind!=='delete') throw new WriteNotAuthorizedError('session deleted (tombstone)');
      if(p.kind!=='delete'||(row&&!row.deleted_at)) checkAncestors(db,sid,ownership);
      const receipt:OperationReceipt={sessionId:sid,operationId:p.operationId,fingerprint:p.fingerprint,kind:p.kind,actor:p.actor,committedAt:now};
      if(p.kind==='delete'){
        receipt.value={deleted:!!row&&!row.deleted_at};
        if(row&&!row.deleted_at){
          const ids=p.payload.cascadeOwned?db.prepare(`WITH RECURSIVE owned(id) AS (
            SELECT session_id FROM sdk_sessions WHERE session_id=? OR root_session_id=?
            UNION SELECT s.session_id FROM sdk_sessions s JOIN owned o ON s.parent_session_id=o.id
          ) SELECT id FROM owned`).pluck().all(sid,sid) as string[]:[sid];
          for(const id of ids) deleteSessionData(db,id,now);
        }
      }else{
        if('expectedRevision' in p){
          const hasTranscript=!!row && row.transcript_revision!==null;
          if(p.expectedRevision===null?hasTranscript:!row||(row.transcript_revision??0)!==p.expectedRevision) throw new SessionConflictError(sid,p.expectedRevision,row?.transcript_revision??undefined);
        }
        if(p.kind==='fork'){
          const cs=p.payload;
          if(cs.kind!=='fork') throw new SessionDataInvalidError(sid,'fork payload mismatch');
          const source=readSessionRow(db,cs.source.sessionId);
          if(!source||source.deleted_at||source.transcript_revision!==cs.sourceRevision) throw new SessionConflictError(sid,null,source?.transcript_revision??undefined);
          const referenced=[...cs.records,...cs.effective,...cs.context.segments.flatMap(s=>s.kind==='records'?s.recordIds:[s.summaryRecordId,...s.covers.recordIds])];
          if(referenced.some(id=>!reachableRecord(db,cs.source.sessionId,id))) throw new SessionDataInvalidError(sid,'fork references outside source');
          receipt.sourceRevision=cs.sourceRevision;
        }
        ensureRow(db,p,ownership,now);
        if(p.kind==='save-todos') db.prepare('UPDATE sdk_sessions SET todos_json=?,todos_updated_at=?,updated_at=? WHERE session_id=?').run(JSON.stringify(p.payload.todos),now,now,sid);
        else if(p.kind!=='register'){
          applyChangeSetSQL(db,sid,p.payload,now);
          // The transcript may commit even if a later operation or the final
          // handoff fails. Retire the local copy in this same transaction.
          const accepted = sid === ownership.rootSessionId && 'newRecords' in p.payload &&
            p.payload.newRecords.find(({ kind, message }) => kind !== 'summary' && message.role === 'user' &&
              !(Array.isArray(message.content) && message.content.length && message.content.every(b => b.type === 'tool_result')));
          if (accepted) {
            const send = db.prepare(`SELECT i.app_session_id, i.generation_id, i.client_message_id FROM sdk_operation_journal j
              JOIN session_input_recovery i USING (app_session_id, generation_id)
              WHERE j.session_id=? AND j.operation_id=?`).get(sid, p.operationId) as
              { app_session_id: string; generation_id: string; client_message_id: string } | undefined;
            if (send) {
              // SDK 4.2.9 checkpoints input before model execution. Keep its identity
              // even when the reply never commits, without retaining another body.
              const acceptedBranchId = readSessionRow(db, sid)?.current_branch_id ?? null;
              db.prepare(`INSERT INTO session_input_receipts
                (app_session_id, generation_id, client_message_id, record_id, message_id) VALUES (?, ?, ?, ?, ?)`)
                .run(send.app_session_id, send.generation_id, send.client_message_id, accepted.recordId, accepted.message.id);
              if (acceptedBranchId) {
                db.prepare(`UPDATE stream_generations SET bound_branch_id=COALESCE(bound_branch_id, ?)
                  WHERE session_id=? AND generation_id=?`)
                  .run(acceptedBranchId, send.app_session_id, send.generation_id);
                if (accepted.message.id && isCronSourceAttributedGeneration(db, send.app_session_id, send.generation_id)) {
                  markCronSourceRecordAnnotation(db, sid, acceptedBranchId, accepted.message.id, accepted.recordId);
                }
              }
              db.prepare('DELETE FROM session_input_recovery WHERE app_session_id=? AND generation_id=?')
                .run(send.app_session_id, send.generation_id);
            }
          }
          receipt.revision=readSessionRow(db,sid)!.transcript_revision!;
        }
      }
      if (p.kind === 'fork' && forkAttempt &&
          db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_sessions'").get()) {
        db.prepare("UPDATE chat_sessions SET hidden=0 WHERE sdk_session_id=?").run(sid);
      }
      saveReceipt(db,receipt,nowMs);
      activateImportManifest(db,p,receipt,changes);
      return structuredClone(receipt);
    });
  }
  const store:SessionStore={
    async loadSession(sid){return snapshot(()=>readState(db,sid));},
    async loadRecords(sid,ids){return snapshot(()=>{
      if(!readState(db,sid)) return ids.map(()=>null);
      return ids.map(id=>reachableRecord(db,sid,id)?readRecord(db,id):null);
    });},
    async loadHistory(sid,bid,opts){return snapshot(()=>{
      const {state,branch}=requireBranch(db,sid,bid);
      let offset=0;
      if(opts?.cursor){
        try{
          const cursor=JSON.parse(Buffer.from(opts.cursor,'base64url').toString());
          if(cursor.sid!==sid||cursor.bid!==bid||cursor.rev!==state.revision||cursor.audit!==!!opts.includeSuperseded||!Number.isSafeInteger(cursor.offset)||cursor.offset<0) throw new Error();
          offset=cursor.offset;
        }catch{throw new SessionDataInvalidError(sid,'stale or invalid history cursor; reload');}
      }
      const ids=opts?.includeSuperseded?branch.records:branch.effective;
      const limit=opts?.limit??Math.max(ids.length,1);
      if(!Number.isSafeInteger(limit)||limit<=0) throw new SessionDataInvalidError(sid,'limit must be positive');
      return {records:ids.slice(offset,offset+limit).map(id=>requireRecord(db,sid,id)),nextCursor:offset+limit<ids.length?Buffer.from(JSON.stringify({sid,bid,rev:state.revision,audit:!!opts?.includeSuperseded,offset:offset+limit})).toString('base64url'):undefined};
    });},
    async loadContext(sid,bid){return snapshot(()=>requireBranch(db,sid,bid).branch.context.segments.flatMap(s=>(s.kind==='records'?s.recordIds:[s.summaryRecordId]).map(id=>requireRecord(db,sid,id).message)));},
    async loadTodos(sid){return snapshot(()=>{const row=readSessionRow(db,sid);return !row||row.deleted_at?[]:JSON.parse(row.todos_json);});},
    async listSessions(filter){return snapshot(()=>{
      const ids=db.prepare('SELECT session_id FROM sdk_sessions WHERE deleted_at IS NULL ORDER BY updated_at DESC').pluck().all() as string[];
      return ids.map(id=>readState(db,id)!).filter(s=>(!filter?.rootSessionId||s.ownership.rootSessionId===filter.rootSessionId)&&(!filter?.parentSessionId||s.ownership.parentSessionId===filter.parentSessionId)).map(s=>s.metadata);
    });},
    async queryOperation(sid,id){return db.transaction(()=>{recycleReceipts(db,options.now(),options.receiptRetentionMs);return lookupReceipt(db,sid,id);}).immediate();},
    commit:(sid,p,opts)=>write(sid,p,'commit',opts),saveTodos:(sid,p,opts)=>write(sid,p,'save-todos',opts),deleteSession:(sid,p,opts)=>write(sid,p,'delete',opts),
  };
  forkBindings.set(store,attempt=>{
    const encoded=canonicalJSON(attempt);
    db.transaction(()=>{
      const existing=db.prepare('SELECT authorization_json FROM sdk_fork_attempts WHERE attempt_id=?').pluck().get(attempt.attemptId);
      if(existing!==undefined && existing!==encoded) throw new OperationConflictError('fork attempt identity conflict');
      db.prepare('INSERT OR IGNORE INTO sdk_fork_attempts VALUES (?,?,?,?)').run(attempt.attemptId,attempt.operationId,attempt.fingerprint,encoded);
    }).immediate();
    return createStore(db,options,attempt);
  });
  snapshotReaders.set(store,(sid,bid)=>snapshot(()=>{
    const {state,branch}=requireBranch(db,sid,bid);
    const ids=new Set([...branch.records,...branch.context.segments.flatMap(s=>s.kind==='records'?s.recordIds:[s.summaryRecordId,...s.covers.recordIds])]);
    return {state,branch,records:new Map([...ids].map(id=>[id,requireRecord(db,sid,id)]))};
  }));
  return store;
}
