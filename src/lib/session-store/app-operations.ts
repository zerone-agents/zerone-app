import { createSessionManagerV2, rebuildRollback, type MessageRecord } from '@zerone-agent/agent-sdk/store';
import { randomUUID } from 'node:crypto';
import { readBranchSnapshot } from './sqlite-store';
import { createAppOperationRuntime } from './runtime';
import { appendSessionMessage } from './operations';
import { getDb } from '../db/connection';
import { readCronOwnedRecordIds, stripCronSourcePrefixFromContent } from '../cron/source-tag-display';
import type { MessageIdentity } from './types';
import type { Message } from '@/types';

export class MessageVersionConflict extends Error {}

/** Undo a user turn. The SDK retains the old branch; workspace files are untouched. */
export async function rollbackAppMessage(appSessionId: string, identity: MessageIdentity, dryRun = false) {
  const runtime = await createAppOperationRuntime(appSessionId);
  try {
    return await runtime.run(async () => {
      if (runtime.agentOptions.sessionId !== identity.sessionId) throw new MessageVersionConflict('message does not belong to main session');
      const { state, branch, records } = readBranchSnapshot(runtime.store, identity.sessionId, identity.branchId);
      const index = branch.effective.indexOf(identity.recordId);
      const selected = records.get(identity.recordId);
      if (state.currentBranchId !== identity.branchId || index < 0 || selected?.messageId !== identity.messageId || selected.kind !== 'message' || selected.message.role !== 'user') {
        throw new MessageVersionConflict('user message version changed; reload');
      }
      // SDK rollback is inclusive. Undo removes the selected user turn, so retain
      // its predecessor; the first turn has an explicitly empty new branch.
      const previous = index > 0 ? records.get(branch.effective[index - 1]) : undefined;
      const plan = previous
        ? rebuildRollback(identity.sessionId, branch, records, previous.messageId)
        : { logs: [], effective: [], context: { segments: [] } };
      // Draft restore is a display projection like history: strip the Cron
      // system envelope only when this exact record has reliable durable
      // attribution (record marker or still-live legacy task/execution join).
      // SDK records, rollback semantics and hand-written tags stay untouched.
      const cronOwned = readCronOwnedRecordIds(getDb(), appSessionId, identity.sessionId, [identity.recordId])
        .has(identity.recordId);
      const restoreContent = cronOwned
        ? stripCronSourcePrefixFromContent(selected.message.content)
        : selected.message.content;
      const result = {
        deletedCount: branch.effective.length - plan.effective.length,
        promptToRestore: typeof restoreContent === 'string' ? restoreContent : JSON.stringify(restoreContent),
        filesChanged: false as const,
      };
      if (!dryRun) await runtime.coordinator.execute(identity.sessionId, {
        kind: 'rollback', expectedRevision: state.revision,
        changeSet: { kind: 'rollback', fromBranchId: branch.branchId,
          atMessageId: previous?.messageId ?? selected.messageId,
          newBranchId: `rb-${randomUUID()}`, records: plan.logs,
          effective: plan.effective, context: plan.context },
      });
      return result;
    });
  } finally { await runtime.close(); }
}

export function recordMessage(appSessionId: string, source: MessageIdentity, record: MessageRecord): Message & { sources: MessageIdentity[] } {
  return { id:record.recordId,session_id:appSessionId,role:record.message.role,content:typeof record.message.content==='string'?record.message.content:JSON.stringify(record.message.content),created_at:record.createdAt,sdk_message_id:record.messageId,sources:[source] };
}

export async function appendAppMessage(appSessionId: string, role: 'user' | 'assistant', content: string) {
  const runtime = await createAppOperationRuntime(appSessionId);
  try {
    return await runtime.run(async () => {
      const sessionId = runtime.agentOptions.sessionId!;
      const result = await appendSessionMessage(runtime.store,runtime.coordinator,{appSessionId,sessionId,rootSessionId:sessionId},{role,content},true);
      const [record] = await runtime.store.loadRecords(sessionId,[result.identity.recordId]);
      if (!record) throw new Error('Committed record missing');
      return recordMessage(appSessionId,result.identity,record);
    });
  } finally { await runtime.close(); }
}

export async function reviseAppMessage(appSessionId: string, identity: MessageIdentity, content: string): Promise<MessageIdentity> {
  const runtime = await createAppOperationRuntime(appSessionId);
  try {
    return await runtime.run(async () => {
      if (runtime.agentOptions.sessionId !== identity.sessionId) throw new MessageVersionConflict('message does not belong to main session');
      const state = await runtime.store.loadSession(identity.sessionId);
      const branch = state?.branches.find(value=>value.branchId===state.currentBranchId);
      if (!branch || branch.branchId!==identity.branchId || !branch.effective.includes(identity.recordId)) throw new MessageVersionConflict('message version changed; reload');
      const [current] = await runtime.store.loadRecords(identity.sessionId,[identity.recordId]);
      if (current?.messageId!==identity.messageId || current.kind!=='message') throw new MessageVersionConflict('message identity mismatch');
      await createSessionManagerV2({store:runtime.store,coordinator:runtime.coordinator}).revise(identity.sessionId,identity.messageId,content);
      const updated = await runtime.store.loadHistory(identity.sessionId,identity.branchId);
      const record = updated.records.find(value=>value.messageId===identity.messageId);
      if (!record) throw new Error('Revised record missing');
      return {...identity,recordId:record.recordId};
    });
  } finally { await runtime.close(); }
}
