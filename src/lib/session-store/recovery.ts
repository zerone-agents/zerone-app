import type Database from 'better-sqlite3';
import { OperationConflictError, OwnershipMismatchError, SessionConflictError, SessionDataInvalidError, WriteNotAuthorizedError, type PreparedOperation, type SessionStore } from '@zerone-agent/agent-sdk/store';
import { lookupReceipt } from './receipts';
import { createOperationJournal, handoffStandaloneOperation } from './journal';
import type { RecoveryOutcome } from './types';

/** resolveStore must return a facade carrying this recovery attempt's new auth. */
export async function recoverOperation(db:Database.Database,input:PreparedOperation,resolveStore:()=>Promise<SessionStore>):Promise<RecoveryOutcome> {
  const p=structuredClone(input),journal=createOperationJournal(db);
  try {
    await journal.persist(p);
    const result=lookupReceipt(db,p.sessionId,p.operationId);
    if(result.status==='recycled') return 'recycled';
    if(result.status==='committed'){
      if(result.receipt.fingerprint!==p.fingerprint) return 'conflict';
    }else{
      const store=await resolveStore();
      if(p.kind==='save-todos') await store.saveTodos(p.sessionId,p);
      else if(p.kind==='delete') await store.deleteSession(p.sessionId,p);
      else await store.commit(p.sessionId,p);
    }
    await journal.release(p.operationId);
    return handoffStandaloneOperation(db,p)?'handed-off':'committed';
  }catch(error){
    if(error instanceof SessionConflictError||error instanceof OperationConflictError||error instanceof OwnershipMismatchError||error instanceof WriteNotAuthorizedError||error instanceof SessionDataInvalidError) return 'conflict';
    return 'unknown';
  }
}
