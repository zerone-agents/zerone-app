import { prepareOperation, rebuildRollback, type PreparedOperation, type SessionStore } from '@zerone-agent/agent-sdk/store';
import { bindSQLiteForkAttempt, readBranchSnapshot } from './sqlite-store';
import type { ForkAttemptAuthorization, SessionBinding } from './types';

export function prepareForkAt(store:SessionStore,sourceSessionId:string,branchId:string,atMessageId:string,target:Pick<SessionBinding,"sessionId"|"rootSessionId"> & Partial<Pick<SessionBinding,"appSessionId">>):PreparedOperation {
  const {state,branch,records}=readBranchSnapshot(store,sourceSessionId,branchId);
  const plan=rebuildRollback(sourceSessionId,branch,records,atMessageId);
  return prepareOperation(target.sessionId,{kind:'fork',expectedRevision:null,changeSet:{
    kind:'fork',newSessionId:target.sessionId,source:{sessionId:sourceSessionId,branchId},sourceRevision:state.revision,
    records:plan.logs,effective:plan.effective,context:plan.context,
    metadata:{...state.metadata,id:target.sessionId},ownership:{rootSessionId:target.rootSessionId},
  }},{actor:{kind:'app-op'}});
}

export function bindForkAttempt(store:SessionStore,attempt:ForkAttemptAuthorization):SessionStore {
  return bindSQLiteForkAttempt(store,attempt);
}
