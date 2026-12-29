import { getDb } from '../db/connection';
import { getStreamRegistry, type StreamGenerationHandle } from '../stream-registry';
import { finalizeGeneration, hasCommittedModelOrToolOutput, type GenerationOutcome } from './generation';
import { recordSessionError } from './events';
import { ContinueClaimStore } from '../db/continue-claims';

/** Stream text is preview only. Durable SDK receipts authorize the handoff. */
export async function settleStreamGeneration(
  appSessionId:string,
  generation:StreamGenerationHandle,
  errorMessage?:string,
  requestedOutcome?:GenerationOutcome,
):Promise<void> {
  await generation.terminalObserved;
  const db=getDb();
  // Error events are independently durable; they never imply a body commit.
  if(errorMessage) recordSessionError(db,appSessionId,generation.generationId,errorMessage);
  const refusal = db.prepare(`SELECT reject_reason FROM session_continue_claims
    WHERE session_id=? AND child_generation_id=? AND status='rejected'`)
    .get(appSessionId, generation.generationId) as { reject_reason: string | null } | undefined;
  const reason = refusal?.reject_reason ?? '';
  if (refusal && (reason.startsWith('bound_') || reason === 'session_forbidden'
    || reason === 'session_not_found' || reason === 'parent_branch_changed_manual_required'
    || reason === 'newer_user_instruction_manual_required' || reason === 'parent_not_found'
    || reason === 'parent_steer_pending_manual_required')) {
    // Only an operation-free refusal is closed locally without handoff. If C
    // already committed real SDK operations (for example archive/binding drift
    // arrived while the first model response or a tool result was in flight),
    // preserve those journals and let normal settlement seal records/commit_token.
    const hasCommittedOperations = hasCommittedModelOrToolOutput(db, { appSessionId, generationId: generation.generationId });
    if (!hasCommittedOperations) {
      new ContinueClaimStore(db).finalizeRefusedContinuation(
        appSessionId, generation.generationId, reason,
      );
      return;
    }
  }
  const usage = getStreamRegistry().getSnapshot(appSessionId, generation.generationId)?.lastUsage;
  finalizeGeneration(db,{appSessionId,generationId:generation.generationId},usage ?? undefined,errorMessage?'failed':requestedOutcome);
}
