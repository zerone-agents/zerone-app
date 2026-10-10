import { getDb } from '../db/connection';
import type { StreamGenerationHandle } from '../stream-registry';
import { finalizeGeneration } from './generation';
import { recordSessionError } from './events';

/** Stream text is preview only. Durable SDK receipts authorize the handoff. */
export async function settleStreamGeneration(appSessionId:string,generation:StreamGenerationHandle,errorMessage?:string):Promise<void> {
  await generation.terminalObserved;
  const db=getDb();
  // Error events are independently durable; they never imply a body commit.
  if(errorMessage) recordSessionError(db,appSessionId,generation.generationId,errorMessage);
  finalizeGeneration(db,{appSessionId,generationId:generation.generationId});
}
