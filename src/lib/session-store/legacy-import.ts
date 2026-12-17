import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import type { SessionData, TodoInfo } from '@zerone-agent/agent-sdk';
import { importLegacySession, WriteCoordinator, canonicalJSON, type PreparedOperation, type ImportReport } from '@zerone-agent/agent-sdk/store';
import { readImportSnapshot } from './import-snapshot';
import { getDb } from '../db/connection';
import { createSQLiteSessionStore } from './sqlite-store';
import { acquireRootLease, releaseRootLease, assertRootAuthorization } from './leases';
import { createOperationJournal, handoffStandaloneOperation } from './journal';
import { makeImportManifest, manifestDigest, legacyRows, type ImportManifest } from './import-manifest';
import type { SessionBinding, HistoryItem } from './types';

interface ImportOptions { db?:Database.Database; baseDir?:string }
interface ImportRow {state:string;operation_id:string;report_json:string|null;manifest_json:string;manifest_hash:string}
async function readJSON(file:string):Promise<unknown|null> {
  try{return JSON.parse(await readFile(file,'utf8'));}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
}
export function validateLegacyTranscript(value:unknown,sid:string):SessionData|null {
  if(value===null)return null;
  if(typeof value!=='object'||!('metadata' in value)||!value.metadata||typeof value.metadata!=='object'||!('id' in value.metadata)||value.metadata.id!==sid||!('messages' in value)||!Array.isArray(value.messages))throw new Error('Invalid legacy transcript');
  const seen=new Set<string>();
  for(const message of value.messages){
    if(!message||typeof message!=='object'||!['user','assistant'].includes(message.role)||!(typeof message.content==='string'||Array.isArray(message.content)))throw new Error('Invalid legacy message');
    if(message.id===undefined)message.id=randomUUID();
    if(typeof message.id!=='string'||!message.id||seen.has(message.id))throw new Error('Ambiguous legacy message id');
    seen.add(message.id);
  }
  return value as SessionData;
}
export function validateLegacyTodos(value:unknown):TodoInfo[]|null {
  if(value===null)return null;
  if(typeof value!=='object'||!('todos' in value)||!Array.isArray(value.todos))throw new Error('Invalid legacy todos');
  for(const todo of value.todos) if(!todo||typeof todo.content!=='string'||!['pending','in_progress','completed'].includes(todo.status)||!['low','medium','high'].includes(todo.priority))throw new Error('Invalid legacy todo');
  return value.todos as TodoInfo[];
}

/** Explicit migration entry; never a history fallback. Files are read only before prepare. */
export async function ensureSessionImported(binding:SessionBinding,options:ImportOptions={}):Promise<ImportReport> {
  const db=options.db??getDb(),sid=binding.sessionId;
  if(!/^[a-zA-Z0-9_-]+$/.test(sid)||binding.rootSessionId!==sid)throw new Error('Invalid legacy session identity');
  const grant=db.transaction(()=>{
    if(!db.prepare('SELECT 1 FROM chat_sessions WHERE id=? AND sdk_session_id=?').get(binding.appSessionId,sid))throw new Error('Import requires registered App main binding');
    if(db.prepare('SELECT 1 FROM sdk_deleted_scopes WHERE app_scope_id=?').get(binding.appSessionId)||db.prepare("SELECT 1 FROM sdk_session_origins WHERE app_session_id=? AND (deleted=1 OR origin='native')").get(binding.appSessionId))throw new Error('Session is not eligible for legacy import');
    // Older bindings without import evidence must stay pending.
    db.prepare("INSERT OR IGNORE INTO sdk_session_origins(app_session_id, origin) VALUES (?, 'pending')").run(binding.appSessionId);
    db.prepare('INSERT OR IGNORE INTO sdk_session_bindings VALUES (?,?,?)').run(sid,binding.appSessionId,sid);
    const registered=db.prepare('SELECT app_session_id,root_session_id FROM sdk_session_bindings WHERE session_id=?').get(sid) as {app_session_id:string;root_session_id:string};
    if(registered.app_session_id!==binding.appSessionId||registered.root_session_id!==sid)throw new Error('Import binding conflict');
    return acquireRootLease(db,sid,randomUUID(),300000,Date.now);
  }).immediate();
  try {
    const existing=db.prepare('SELECT * FROM sdk_imports WHERE app_session_id=?').get(binding.appSessionId) as ImportRow|undefined;
    if(existing?.state==='deleted')throw new Error('Deleted import');
    const baseJournal=createOperationJournal(db);
    if(existing){
      const manifest=JSON.parse(existing.manifest_json) as ImportManifest;
      if(manifestDigest(manifest)!==existing.manifest_hash||manifest.sessionId!==sid||manifest.appSessionId!==binding.appSessionId||manifest.operationId!==existing.operation_id)throw new Error('Frozen import manifest changed');
    }
    if(existing?.state==='imported'&&existing.report_json){
      const pending=db.prepare('SELECT prepared_json FROM sdk_operation_journal WHERE operation_id=?').pluck().get(existing.operation_id) as string|null;
      if(pending){await baseJournal.release(existing.operation_id);handoffStandaloneOperation(db,JSON.parse(pending) as PreparedOperation);}
      return JSON.parse(existing.report_json) as ImportReport;
    }
    const journal={release:baseJournal.release,persist:async(p:PreparedOperation)=>{
      db.transaction(()=>{
        assertRootAuthorization(db,sid,grant.auth,Date.now());
        const old=db.prepare('SELECT * FROM sdk_imports WHERE app_session_id=?').get(binding.appSessionId) as ImportRow|undefined;
        if(old){
          const m=JSON.parse(old.manifest_json) as ImportManifest;
          if(old.operation_id!==p.operationId||manifestDigest(m)!==old.manifest_hash||m.fingerprint!==p.fingerprint)throw new Error('Frozen import manifest changed');
          const saved=db.prepare('SELECT prepared_json,state FROM sdk_operation_journal WHERE operation_id=?').get(p.operationId) as {prepared_json:string|null;state:string}|undefined;
          if(!saved||saved.state==='cancelled'||!saved.prepared_json||canonicalJSON(JSON.parse(saved.prepared_json))!==canonicalJSON(p))throw new Error('Frozen import journal changed');
          return;
        }
        const m=makeImportManifest(db,binding.appSessionId,p);
        db.prepare("INSERT INTO sdk_operation_journal VALUES (?,?,?,?,?,NULL,'prepared',?)").run(p.operationId,sid,p.fingerprint,JSON.stringify(p),binding.appSessionId,Date.now());
        db.prepare("INSERT INTO sdk_imports VALUES (?,?,?,?,?,'prepared',NULL)").run(binding.appSessionId,sid,p.operationId,manifestDigest(m),JSON.stringify(m));
      }).immediate();
    }};
    const store=createSQLiteSessionStore(db,{authorization:'required',now:Date.now,receiptRetentionMs:Infinity});
    const coordinator=new WriteCoordinator({store,journal,fencing:{identity:grant.auth}});
    let resume:PreparedOperation|undefined;
    if(existing){
      const raw=db.prepare('SELECT prepared_json FROM sdk_operation_journal WHERE operation_id=?').pluck().get(existing.operation_id) as string|null|undefined;
      if(!raw)throw new Error('Pending import recovery handle missing');
      resume=JSON.parse(raw) as PreparedOperation;
      if(manifestDigest(JSON.parse(existing.manifest_json))!==existing.manifest_hash)throw new Error('Frozen import manifest changed');
    }
    const base=options.baseDir??join(process.env.HOME??process.env.USERPROFILE??'/tmp','.agents','sessions');
    const readSource=async(name:'transcript.json'|'todos.json')=>{
      const snapshot=await readImportSnapshot(db,binding.appSessionId,sid,name);
      if(snapshot.configured) return snapshot.value;
      if(!options.baseDir) throw new Error('Activation import snapshot is required');
      return readJSON(join(base,sid,name));
    };
    const result=await importLegacySession({store,coordinator,resume,legacyReader:async()=>validateLegacyTranscript(await readSource('transcript.json'),sid),legacyTodosReader:async()=>validateLegacyTodos(await readSource('todos.json'))},sid);
    if(result.status==='imported'){
      const row=db.prepare('SELECT report_json FROM sdk_imports WHERE app_session_id=? AND state=\'imported\'').get(binding.appSessionId) as {report_json:string}|undefined;
      if(!row)throw new Error('Import receipt lacks atomic App activation');
      const pending=db.prepare('SELECT prepared_json FROM sdk_operation_journal WHERE operation_id=?').pluck().get(result.operationId) as string|null;
      if(pending){await baseJournal.release(result.operationId);handoffStandaloneOperation(db,JSON.parse(pending) as PreparedOperation);}
      return JSON.parse(row.report_json) as ImportReport;
    }
    return result; // Unknown keeps the frozen manifest and original pending operation.
  } finally {releaseRootLease(db,grant);}
}

export async function readLegacyArchive(appSessionId:string,options:{db?:Database.Database}={}):Promise<HistoryItem[]> {
  const db=options.db??getDb();
  const row=db.prepare("SELECT manifest_json,manifest_hash FROM sdk_imports WHERE app_session_id=? AND state='imported'").get(appSessionId) as {manifest_json:string;manifest_hash:string}|undefined;
  if(!row)return [];
  const manifest=JSON.parse(row.manifest_json) as ImportManifest;
  if (manifestDigest(manifest)!==row.manifest_hash || manifest.appSessionId!==appSessionId) throw new Error('Frozen archive manifest changed');
  const current=legacyRows(db,appSessionId);
  if (current.length!==manifest.rows.length || current.some((entry,index)=>entry.id!==manifest.rows[index].id || manifestDigest(entry)!==manifest.rows[index].hash)) throw new Error('Frozen archive rows changed');
  const unmapped=new Set(manifest.rows.filter(r=>!r.recordId).map(r=>r.id));
  return current.filter(r=>unmapped.has(r.id)).map(r=>({id:r.id,sources:[],kind:'message',blocks:[r.content]}));
}
