import type { AgentRuntimeEvent, AgentRuntimeEventType } from '@/types';
import type { CanonicalRuntimeEvent } from '../stream-registry/types';
import type { ProjectionClock } from './projection-clock';

export const STREAM_PROTOCOL_VERSION = 2 as const;
export const MAX_DATA_FRAME_BYTES = 64 * 1024;

export interface StreamIdentity {
  sessionId: string;
  generationId: string;
}

export interface StreamCursor extends StreamIdentity {
  subscriptionEpoch: string;
  appliedSeq: number;
}

export interface DeltaOperation {
  fromSeq: number;
  throughSeq: number;
  kind: CanonicalRuntimeEvent['type'] | 'runtime_fragment';
  payload: Omit<AgentRuntimeEvent, 'type'> & { projectionClock?: ProjectionClock; fragmentId?: string; partIndex?: number; partCount?: number };
}

export interface StreamDeltaBatch extends StreamIdentity {
  type: 'stream.delta-batch';
  subscriptionEpoch: string;
  fromSeq: number;
  throughSeq: number;
  operations: DeltaOperation[];
}

export interface PersistedProof extends StreamIdentity {
  committedThroughSeq: number;
  commitToken: string;
}

export interface GenerationDescriptor {
  generationId: string;
  state: 'running' | 'terminal-awaiting-persist' | 'persisted-awaiting-reconciliation' | 'interrupted';
  headSeq: number | null;
  startedAt: number;
  /** Durable interruption marker for an uncommitted generation. */
  interruptedAt?: number;
  /** An interrupted send can be reconciled from history (SDK input or local copy). */
  recoveredInputId?: string;
  persistedProof: Pick<PersistedProof, 'committedThroughSeq' | 'commitToken'> | null;
}

export interface StreamGenerationInventory {
  type: 'stream.generation-inventory';
  sessionId: string;
  inventoryRevision: number;
  activeGeneration: GenerationDescriptor | null;
  unreconciledGenerations: GenerationDescriptor[];
}

export interface StreamSummarySnapshot extends StreamIdentity {
  type: 'stream.summary-snapshot';
  summary: SessionStreamSummary;
}

export interface StreamSummarySync {
  type: 'stream.summary-sync';
  syncId: string;
  chunkIndex: number;
  totalChunks: number;
  snapshots: StreamSummarySnapshot[];
}

export interface StreamSummarySubscribe {
  type: 'stream.summary-subscribe';
  protocolVersion: 2;
}

export interface StreamControlSubscribe {
  type: 'stream.control-subscribe';
  protocolVersion: 2;
  sessionIds: string[];
}

export interface StreamDataSubscribe extends StreamIdentity {
  type: 'stream.data-subscribe';
  protocolVersion: 2;
  subscriptionEpoch: string;
  mode: 'foreground' | 'background';
  sinceSeq: number;
}

export interface StreamDataUnsubscribe extends StreamIdentity {
  type: 'stream.data-unsubscribe';
  subscriptionEpoch: string;
}

export interface StreamSetMode extends StreamIdentity {
  type: 'stream.set-mode';
  subscriptionEpoch: string;
  mode: 'foreground' | 'background';
  sinceSeq: number;
}

export interface StreamCatchup extends StreamIdentity {
  type: 'stream.catchup';
  replacesSubscriptionEpoch: string;
  subscriptionEpoch: string;
  sinceSeq: number;
}

export interface StreamSnapshotChunk extends StreamIdentity {
  type: 'stream.snapshot-chunk';
  subscriptionEpoch: string;
  snapshotId: string;
  partIndex: number;
  partCount: number;
  throughSeq: number;
  reason: 'sequence-gap' | 'retention-expired' | 'invalid-checkpoint';
  encodedChunk: string;
}

export interface StreamResyncRequired extends StreamIdentity {
  type: 'stream.resync-required';
  subscriptionEpoch: string;
  reason: 'backpressure' | 'server-reset';
}

export interface SessionStreamSummary {
  phase: 'active' | 'completed' | 'error' | 'stopped';
  pendingPermission: boolean;
  pendingQuestions: number;
}

/** Bounded primary error information; full diagnostics remain in the session history. */
export interface StreamSignalFailure {
  errorCode?: string;
  errorParams?: Record<string, string | number>;
  message?: string;
}

export interface StreamSignal extends StreamIdentity {
  type: 'stream.signal';
  eventId: string;
  eventSeq: number;
  kind: 'permission' | 'question' | 'failed' | 'completed';
  action: 'requested' | 'resolved' | 'terminal';
  emittedAt: number;
  deliveryDeadlineAt: number;
  summary: SessionStreamSummary;
  preview?: string;
  failure?: StreamSignalFailure;
  reason?: 'server-restart';
}

export type StreamSignalAck = StreamIdentity & { type: 'stream.signal-ack'; eventId: string };
export type StreamPersistFailed = StreamIdentity & { type: 'stream.persist-failed'; retryable: boolean };

export type StreamPersisted = PersistedProof & { type: 'stream.persisted' };
export type StreamReconciled = StreamIdentity & { type: 'stream.reconciled'; commitToken: string };
export type StreamReconciledAck = StreamIdentity & {
  type: 'stream.reconciled-ack'; commitToken: string; reconciledAt: number;
};

const eventTypes = new Set<DeltaOperation['kind']>([
  'text', 'reasoning', 'tool_use', 'tool_use_pending', 'tool_result', 'tool_output',
  'tool_timeout', 'compact', 'status', 'result', 'usage', 'error', 'permission_request',
  'permission_resolved', 'user_question', 'question_resolved', 'mode_changed',
  'task_update', 'subagent_done', 'keep_alive', 'stopped', 'assistant_uuid', 'done',
  'runtime_fragment', 'stream_terminal',
]);
const coalescibleTypes = new Set<AgentRuntimeEventType>(['text', 'reasoning', 'tool_output']);
const encoder = new TextEncoder();

/** The same byte accounting runs in Node and the browser, including JSON escaping. */
export function encodedFrameBytes(value: unknown): number {
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new TypeError('Frame is not JSON serializable');
  return encoder.encode(encoded).byteLength;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sequence(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

export type DeltaValidation = { ok: true; throughSeq: number; duplicate?: true } | { ok: false };

/** Runtime shape validation is independent of the wire-frame size after fragment assembly. */
export function isCanonicalRuntimeEvent(value: unknown): value is CanonicalRuntimeEvent {
  return record(value) && value.type !== 'runtime_fragment' && eventTypes.has(value.type as AgentRuntimeEventType)
    && validProjectionClock(value.projectionClock)
    && typeof value.data === 'string'
    && (value.parent_tool_use_id === undefined || typeof value.parent_tool_use_id === 'string')
    && (value.task_index === undefined || sequence(value.task_index))
    && (value.task_description === undefined || typeof value.task_description === 'string')
    && (value.type !== 'stream_terminal' || parseTerminalState(value.data) !== null);
}

function validProjectionClock(value: unknown): boolean {
  return value === undefined || (record(value) && typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 256 && sequence(value.time));
}

export interface TerminalState {
  phase: 'completed' | 'stopped' | 'error'; completedAt: number;
  error: string | null; errorCode: string | null; errorParams: Record<string, string | number> | null;
  isUserStopped: boolean; isSteered?: boolean;
}
export function parseTerminalState(data: string): TerminalState | null {
  try {
    const value: unknown = JSON.parse(data);
    if (!record(value) || !['completed', 'stopped', 'error'].includes(String(value.phase)) || !sequence(value.completedAt)
      || (value.error !== null && typeof value.error !== 'string') || (value.errorCode !== null && typeof value.errorCode !== 'string')
      || typeof value.isUserStopped !== 'boolean' || (value.isSteered !== undefined && typeof value.isSteered !== 'boolean')
      || (value.errorParams !== null && (!record(value.errorParams) || !Object.values(value.errorParams).every(item =>
        typeof item === 'string' || (typeof item === 'number' && Number.isFinite(item)))))) return null;
    return value as unknown as TerminalState;
  } catch { return null; }
}

/** Validate the entire envelope and all spans before a caller mutates its document. */
export function validateDeltaBatch(value: unknown, cursor: StreamCursor): DeltaValidation {
  const invalid: DeltaValidation = { ok: false };
  if (!record(value) || value.type !== 'stream.delta-batch'
    || value.sessionId !== cursor.sessionId || value.generationId !== cursor.generationId
    || value.subscriptionEpoch !== cursor.subscriptionEpoch || !sequence(cursor.appliedSeq)
    || !sequence(value.fromSeq) || !sequence(value.throughSeq)
    || value.fromSeq < 1 || value.throughSeq < value.fromSeq
    || !Array.isArray(value.operations) || value.operations.length === 0) return invalid;
  if (value.throughSeq <= cursor.appliedSeq) return { ok: true, throughSeq: cursor.appliedSeq, duplicate: true };
  if (value.fromSeq !== cursor.appliedSeq + 1) return invalid;
  try {
    if (encodedFrameBytes(value) > MAX_DATA_FRAME_BYTES) return invalid;
  } catch { return invalid; }
  let next = value.fromSeq;
  for (const operation of value.operations) {
    if (!record(operation) || !sequence(operation.fromSeq) || !sequence(operation.throughSeq)
      || operation.fromSeq !== next || operation.throughSeq < operation.fromSeq
      || operation.throughSeq > value.throughSeq
      || !eventTypes.has(operation.kind as AgentRuntimeEventType)
      || !record(operation.payload) || typeof operation.payload.data !== 'string') return invalid;
    if (operation.fromSeq !== operation.throughSeq
      && !coalescibleTypes.has(operation.kind as AgentRuntimeEventType)) return invalid;
    const payload = operation.payload;
    if (!validProjectionClock(payload.projectionClock)) return invalid;
    if (operation.kind === 'stream_terminal' && !parseTerminalState(payload.data as string)) return invalid;
    if (operation.kind === 'runtime_fragment' && (typeof payload.fragmentId !== 'string' || !payload.fragmentId
      || !sequence(payload.partIndex) || !sequence(payload.partCount) || payload.partCount < 1
      || payload.partIndex >= payload.partCount)) return invalid;
    if (payload.parent_tool_use_id !== undefined && typeof payload.parent_tool_use_id !== 'string') return invalid;
    if (payload.task_index !== undefined && !sequence(payload.task_index)) return invalid;
    if (payload.task_description !== undefined && typeof payload.task_description !== 'string') return invalid;
    next = operation.throughSeq + 1;
  }
  return next === value.throughSeq + 1 ? { ok: true, throughSeq: value.throughSeq } : invalid;
}

export interface SnapshotAssemblyCursor extends StreamIdentity {
  subscriptionEpoch: string;
  snapshotId: string;
  nextPartIndex: number;
  partCount: number;
  throughSeq: number;
}

/** Call before appending bytes; a rejected part must not advance the assembly. */
export function validateSnapshotChunk(value: unknown, assembly: SnapshotAssemblyCursor): value is StreamSnapshotChunk {
  if (!record(value) || value.type !== 'stream.snapshot-chunk'
    || value.sessionId !== assembly.sessionId || value.generationId !== assembly.generationId
    || value.subscriptionEpoch !== assembly.subscriptionEpoch || value.snapshotId !== assembly.snapshotId
    || typeof value.snapshotId !== 'string' || value.snapshotId.length === 0
    || !sequence(value.partIndex) || value.partIndex !== assembly.nextPartIndex
    || !sequence(value.partCount) || value.partCount < 1 || value.partCount !== assembly.partCount
    || value.partIndex >= value.partCount || !sequence(value.throughSeq)
    || value.throughSeq !== assembly.throughSeq || typeof value.encodedChunk !== 'string'
    || !['sequence-gap', 'retention-expired', 'invalid-checkpoint'].includes(String(value.reason))) return false;
  try { return encodedFrameBytes(value) <= MAX_DATA_FRAME_BYTES; } catch { return false; }
}
