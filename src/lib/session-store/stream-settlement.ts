import { getDb } from '../db/connection';
import { getStreamRegistry, type StreamGenerationHandle } from '../stream-registry';
import { finalizeGeneration, type GenerationOutcome } from './generation';
import { recordSessionError } from './events';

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
  const usage = getStreamRegistry().getSnapshot(appSessionId, generation.generationId)?.lastUsage;
  finalizeGeneration(db,{appSessionId,generationId:generation.generationId},usage ?? undefined,errorMessage?'failed':requestedOutcome);
}
