import type { GenerationDescriptor, PersistedProof, StreamGenerationInventory, StreamSignal, StreamSummarySnapshot, StreamSummarySync } from './protocol';
import { isStreamSignalFailure } from './signal-error';

export const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256;
const seq = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
export function isPersistedProof(value: unknown): value is PersistedProof {
  return isRecord(value) && id(value.sessionId) && id(value.generationId) && id(value.commitToken) && seq(value.committedThroughSeq);
}
function descriptor(value: unknown): value is GenerationDescriptor {
  if (!isRecord(value) || !id(value.generationId) || !seq(value.startedAt)) return false;
  if (value.recoveredInputId !== undefined && (value.state !== 'interrupted' || !id(value.recoveredInputId))) return false;
  if (value.state === 'running') return value.headSeq === null && value.persistedProof === null && value.interruptedAt === undefined;
  if (value.state === 'interrupted') return (value.headSeq === null || seq(value.headSeq))
    && value.persistedProof === null && seq(value.interruptedAt);
  if (value.interruptedAt !== undefined) return false;
  if (!seq(value.headSeq)) return false;
  if (value.state === 'terminal-awaiting-persist') return value.persistedProof === null;
  return value.state === 'persisted-awaiting-reconciliation' && isRecord(value.persistedProof)
    && id(value.persistedProof.commitToken) && value.persistedProof.committedThroughSeq === value.headSeq;
}
export function isGenerationInventory(value: unknown): value is StreamGenerationInventory {
  if (!isRecord(value) || value.type !== 'stream.generation-inventory' || !id(value.sessionId) || !seq(value.inventoryRevision)
    || (value.activeGeneration !== null && !descriptor(value.activeGeneration)) || !Array.isArray(value.unreconciledGenerations)
    || !value.unreconciledGenerations.every(descriptor)) return false;
  const ids = value.unreconciledGenerations.map(item => item.generationId);
  if (value.activeGeneration) ids.push((value.activeGeneration as GenerationDescriptor).generationId);
  return new Set(ids).size === ids.length;
}
export function isStreamSignal(value: unknown): value is StreamSignal {
  if (!isRecord(value) || value.type !== 'stream.signal' || !id(value.sessionId) || !id(value.generationId) || !id(value.eventId)
    || (value.preview !== undefined && (typeof value.preview !== 'string' || value.preview.length > 512))
    || (value.failure !== undefined && (value.kind !== 'failed' || !isStreamSignalFailure(value.failure)))
    || !seq(value.eventSeq) || !seq(value.emittedAt) || !seq(value.deliveryDeadlineAt) || value.deliveryDeadlineAt < value.emittedAt
    || !isRecord(value.summary) || !['active', 'completed', 'error', 'stopped'].includes(String(value.summary.phase))
    || typeof value.summary.pendingPermission !== 'boolean' || !seq(value.summary.pendingQuestions)) return false;
  if (value.reason !== undefined && (value.reason !== 'server-restart' || value.kind !== 'failed' || value.summary.phase !== 'error')) return false;
  return ['failed', 'completed'].includes(String(value.kind)) ? value.action === 'terminal'
    : ['permission', 'question'].includes(String(value.kind)) && ['requested', 'resolved'].includes(String(value.action));
}

export function isSummarySnapshot(value: unknown): value is StreamSummarySnapshot {
  return isRecord(value) && value.type === 'stream.summary-snapshot'
    && id(value.sessionId) && id(value.generationId)
    && isRecord(value.summary) && ['active', 'completed', 'error', 'stopped'].includes(String(value.summary.phase))
    && typeof value.summary.pendingPermission === 'boolean' && seq(value.summary.pendingQuestions);
}

export function isSummarySync(value: unknown): value is StreamSummarySync {
  return isRecord(value) && value.type === 'stream.summary-sync'
    && id(value.syncId) && seq(value.chunkIndex) && seq(value.totalChunks)
    && value.totalChunks >= 1 && value.chunkIndex < value.totalChunks
    && Array.isArray(value.snapshots) && value.snapshots.every(isSummarySnapshot);
}

/** Ignore property insertion order and unused fields when comparing equal revisions. */
export function inventoryFingerprint(inventory: StreamGenerationInventory): string {
  const normalize = (value: GenerationDescriptor | null) => value && [value.generationId, value.state, value.startedAt, value.headSeq,
    value.persistedProof?.commitToken ?? null, value.persistedProof?.committedThroughSeq ?? null, value.interruptedAt ?? null,
    value.recoveredInputId ?? null];
  return JSON.stringify([normalize(inventory.activeGeneration), [...inventory.unreconciledGenerations]
    .sort((a, b) => a.generationId.localeCompare(b.generationId)).map(normalize)]);
}
