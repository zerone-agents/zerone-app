import { randomUUID } from 'node:crypto';
import { WriteCoordinator } from '@zerone-agent/agent-sdk/store';
import { getDb, getSession, createSession, updateSdkSessionId } from '../db';
import { createSQLiteSessionStore, readBranchSnapshot } from './sqlite-store';
import { prepareAppSessionAccess } from './first-access';
import { assertSessionStoreReady } from './cutover';
import { acquireRootLease, releaseRootLease } from './leases';
import { prepareForkAt, bindForkAttempt } from './fork';
import { createOperationJournal, handoffStandaloneOperation } from './journal';
import { trackRuntimeCreation } from './lifecycle';
import { MessageVersionConflict } from './app-operations';
import type { MessageIdentity } from './types';
import { withSyncChanges } from '../sync/v2/changes';

/** Register the entire standalone operation with shutdown before it can yield. */
export async function forkAppSession(appSessionId: string, identity: MessageIdentity) {
  const runtime = await trackRuntimeCreation(async () => {
    const result = executeFork(appSessionId, identity);
    // Attach rejection handling immediately, including during shutdown.
    const completion = result.then(() => undefined, () => undefined);
    return { result, close: () => completion };
  });
  try { return await runtime.result; }
  finally { await runtime.close(); }
}

async function executeFork(appSessionId: string, identity: MessageIdentity) {
  const db = getDb();
  assertSessionStoreReady(db);
  await prepareAppSessionAccess(db, appSessionId);
  const store = createSQLiteSessionStore(db, {now:Date.now,authorization:'required',receiptRetentionMs:Infinity});
  const setup = withSyncChanges(db, () => {
    const session = getSession(appSessionId);
    if (!session || session.sdk_session_id !== identity.sessionId || db.prepare('SELECT 1 FROM sdk_deleted_scopes WHERE app_scope_id=?').get(appSessionId)) {
      throw new MessageVersionConflict('source session unavailable');
    }
    const { state, branch, records } = readBranchSnapshot(store,identity.sessionId,identity.branchId);
    const record = records.get(identity.recordId);
    if (state.currentBranchId !== identity.branchId || !branch.effective.includes(identity.recordId) || record?.messageId !== identity.messageId || record.kind !== 'message') {
      throw new MessageVersionConflict('message version changed; reload');
    }
    // Source acquisition precedes target creation. Both grants are acquired in
    // one SQLite transaction, and are never inferred from somebody else's lock.
    const source = acquireRootLease(db,identity.sessionId,randomUUID(),300_000,Date.now);
    const targetId = randomUUID();
    const prepared = prepareForkAt(store,identity.sessionId,identity.branchId,identity.messageId,{sessionId:targetId,rootSessionId:targetId});
    const targetSession = createSession(`${session.title} (Fork)`,session.model,session.system_prompt,session.working_directory,session.mode,session.provider_id,session.permission_profile,session.agent_id,undefined,session.model_selection_id,session.effort);
    db.prepare("UPDATE chat_sessions SET hidden=1 WHERE id=?").run(targetSession.id);
    updateSdkSessionId(targetSession.id,targetId);
    db.prepare('INSERT INTO sdk_session_bindings VALUES (?,?,?)').run(targetId,targetSession.id,targetId);
    const target = acquireRootLease(db,targetId,randomUUID(),300_000,Date.now);
    return {source,target,targetSession,targetId,prepared};
  });
  try {
    const { prepared } = setup;
    const bound = bindForkAttempt(store,{
      attemptId:randomUUID(),operationId:prepared.operationId,fingerprint:prepared.fingerprint,
      sourceSessionId:identity.sessionId,source:setup.source,targetSessionId:setup.targetId,target:setup.target,
    });
    const coordinator = new WriteCoordinator({store:bound,journal:createOperationJournal(db),fencing:{identity:setup.target.auth}});
    await coordinator.retry(setup.targetId,prepared);
    handoffStandaloneOperation(db,prepared);
    return {newSessionId:setup.targetSession.id};
  } finally {
    // Unknown results retain the target binding, journal and fork attempt for
    // recovery. Never substitute a DB-only copy or clear pending on failure.
    releaseRootLease(db,setup.target);
    releaseRootLease(db,setup.source);
  }
}
