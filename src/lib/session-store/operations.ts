import { randomUUID } from 'node:crypto';
import type { NormalizedMessageParam } from '@zerone-agent/agent-sdk';
import { SessionDataInvalidError, type SessionStore, type WriteCoordinator } from '@zerone-agent/agent-sdk/store';
import type { MessageWriteResult, SessionBinding } from './types';

export async function appendSessionMessage(store:SessionStore,coordinator:WriteCoordinator,binding:SessionBinding,input:NormalizedMessageParam,contextAppend:boolean):Promise<MessageWriteResult> {
  const sid=binding.sessionId;
  let state=await store.loadSession(sid);
  if(!state){
    await coordinator.execute(sid,{kind:'register',ownership:{rootSessionId:binding.rootSessionId}});
    state=await store.loadSession(sid);
  }
  if(!state||state.ownership.rootSessionId!==binding.rootSessionId) throw new SessionDataInvalidError(sid,'binding mismatch');
  const message=structuredClone(input);message.id??=randomUUID();
  const recordId=randomUUID(),branchId=state.currentBranchId||randomUUID();
  const newRecords=[{recordId,message,actor:{kind:'app-op' as const}}];
  const receipt=await coordinator.execute(sid,state.branches.length===0
    ?{kind:'checkpoint',expectedRevision:null,changeSet:{kind:'checkpoint',branchId,newRecords,context:{segments:contextAppend?[{kind:'records',recordIds:[recordId]}]:[]}}}
    :{kind:'append',expectedRevision:state.revision,changeSet:{kind:'append',branchId,newRecords,contextAppend}});
  return {identity:{sessionId:sid,branchId,messageId:message.id,recordId},receipt};
}
