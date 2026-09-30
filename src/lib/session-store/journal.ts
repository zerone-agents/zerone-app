import type Database from 'better-sqlite3';
import { canonicalJSON, OperationConflictError, type OperationJournal, type PreparedOperation } from '@zerone-agent/agent-sdk/store';
import type { GenerationKey } from './types';
import { lookupReceipt } from './receipts';

export function createOperationJournal(db:Database.Database,generation?:GenerationKey):OperationJournal {
  const binding=generation?structuredClone(generation):undefined;
  return {
    async persist(input){
      const p=structuredClone(input);
      db.transaction(()=>{
        const row=db.prepare('SELECT * FROM sdk_operation_journal WHERE operation_id=?').get(p.operationId) as
          {session_id:string;fingerprint:string;prepared_json:string|null;app_session_id:string|null;generation_id:string|null;state:string}|undefined;
        if(row){
          if(row.session_id!==p.sessionId||row.fingerprint!==p.fingerprint||(row.prepared_json!==null&&canonicalJSON(JSON.parse(row.prepared_json))!==canonicalJSON(p))) throw new OperationConflictError('journal operation conflict');
          if(binding && (row.app_session_id!==binding.appSessionId||row.generation_id!==binding.generationId)) throw new OperationConflictError('operation belongs to another generation');
          if(row.state==='cancelled') throw new OperationConflictError('operation cancelled; replay forbidden');
          return;
        }
        if(binding){
          const control=db.prepare('SELECT sealed FROM sdk_generation_control WHERE app_session_id=? AND generation_id=?').get(binding.appSessionId,binding.generationId) as {sealed:number}|undefined;
          if(!control||control.sealed) throw new Error('generation missing or sealed');
        }
        db.prepare('INSERT INTO sdk_operation_journal VALUES (?,?,?,?,?,?,?,?)').run(p.operationId,p.sessionId,p.fingerprint,JSON.stringify(p),binding?.appSessionId??null,binding?.generationId??null,'prepared',Date.now());
        if(binding) db.prepare('INSERT INTO sdk_generation_operations (app_session_id,generation_id,operation_id,session_id) VALUES (?,?,?,?)').run(binding.appSessionId,binding.generationId,p.operationId,p.sessionId);
      }).immediate();
    },
    async release(operationId){
      db.transaction(()=>{
        const row=db.prepare('SELECT session_id,fingerprint,state FROM sdk_operation_journal WHERE operation_id=?').get(operationId) as {session_id:string;fingerprint:string;state:string}|undefined;
        if(!row) throw new Error('journal entry missing');
        if(row.state==='cancelled') throw new OperationConflictError('cancelled journal entry');
        const result=lookupReceipt(db,row.session_id,operationId);
        if(result.status!=='committed'||result.receipt.fingerprint!==row.fingerprint) throw new Error('journal release requires matching committed receipt');
        db.prepare("UPDATE sdk_operation_journal SET state='committed' WHERE operation_id=? AND state='prepared'").run(operationId);
        db.prepare(`UPDATE sdk_generation_operations SET state='committed',commit_seq=(
          SELECT commit_seq FROM sdk_operation_receipts WHERE session_id=? AND operation_id=?)
          WHERE operation_id=? AND session_id=? AND state='prepared'`).run(row.session_id,operationId,operationId,row.session_id);
      }).immediate();
    },
  };
}

export function handoffStandaloneOperation(db:Database.Database,p:PreparedOperation):boolean {
  return db.transaction(()=>{
    const row=db.prepare('SELECT generation_id,state FROM sdk_operation_journal WHERE operation_id=? AND session_id=? AND fingerprint=?').get(p.operationId,p.sessionId,p.fingerprint) as {generation_id:string|null;state:string}|undefined;
    if(!row || (row.state!=='committed'&&row.state!=='handed-off')) throw new Error('handoff requires committed journal');
    if(row.generation_id!==null) return false;
    db.prepare("UPDATE sdk_operation_journal SET state='handed-off',prepared_json=NULL WHERE operation_id=?").run(p.operationId);
    return true;
  }).immediate();
}
