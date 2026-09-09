import type { SessionStreamSnapshot } from '@/types';
import type { CanonicalRuntimeEvent, ServerStreamState } from '../stream-registry/types';
import { buildServerSnapshot } from '../stream-registry/snapshot';
import { markBlocksComplete } from '../stream-session-manager/stream-blocks';
import { assembleFinalContent } from '../stream-session-manager/final-content';
import { DeltaEventDecoder } from './delta-event-decoder';
import { applyIncrementalRuntimeEvent, getIncrementalMetrics } from './incremental-state';
import { parseTerminalState, type StreamIdentity } from './protocol';

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const nullableString = (value: unknown) => value === null || typeof value === 'string';
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Validate before replacing the checkpoint, including the nested collections consumed by UI. */
export function isStreamSnapshot(value: unknown, sessionId: string): value is SessionStreamSnapshot {
  if (!record(value) || value.sessionId !== sessionId || !['active', 'completed', 'error', 'stopped', 'reconnecting'].includes(String(value.phase))
    || typeof value.streamingContent !== 'string' || typeof value.streamingReasoning !== 'string' || typeof value.streamingToolOutput !== 'string'
    || !finite(value.startedAt) || value.startedAt < 0 || (value.completedAt !== null && !finite(value.completedAt))
    || !nullableString(value.error) || !nullableString(value.errorCode) || !nullableString(value.finalMessageContent)
    || (value.statusText !== undefined && typeof value.statusText !== 'string')
    || ![null, 'allow', 'deny'].includes(value.permissionResolved as null)
    || !Array.isArray(value.streamingBlocks) || !Array.isArray(value.toolUses) || !Array.isArray(value.toolResults) || !Array.isArray(value.pendingQuestions)) return false;
  if (value.pendingPermission !== null && (!record(value.pendingPermission) || typeof value.pendingPermission.permissionRequestId !== 'string'
    || typeof value.pendingPermission.toolName !== 'string' || !record(value.pendingPermission.toolInput))) return false;
  if (!value.toolUses.every(tool => record(tool) && typeof tool.id === 'string' && typeof tool.name === 'string')
    || !value.toolResults.every(result => record(result) && typeof result.tool_use_id === 'string' && typeof result.content === 'string')
    || !value.pendingQuestions.every(question => record(question) && typeof question.questionId === 'string' && typeof question.question === 'string'
      && (question.options === undefined || (Array.isArray(question.options) && question.options.every(option => record(option) && typeof option.label === 'string'))))) return false;
  const queue = [...value.streamingBlocks];
  const visited = new Set<object>();
  while (queue.length) {
    const block: unknown = queue.pop();
    if (!record(block) || visited.has(block) || !['text', 'reasoning', 'tool_use', 'tool_result', 'compact', 'warning'].includes(String(block.type))
      || typeof block.id !== 'string' || typeof block.content !== 'string') return false;
    visited.add(block);
    if (block.children !== undefined) {
      if (!Array.isArray(block.children)) return false;
      for (const child of block.children) queue.push(child);
    }
  }
  return true;
}

export function emptyStreamSnapshot(sessionId: string, startedAt: number): SessionStreamSnapshot {
  return { sessionId, startedAt, phase: 'active', streamingContent: '', streamingReasoning: '', streamingBlocks: [],
    toolUses: [], toolResults: [], streamingToolOutput: '', statusText: undefined, pendingPermission: null, permissionResolved: null,
    completedAt: null, error: null, errorCode: null, errorParams: null, finalMessageContent: null, pendingQuestions: [], lastUsage: null };
}

function fromSnapshot(snapshot: SessionStreamSnapshot): ServerStreamState {
  const owned = structuredClone(snapshot);
  const state: ServerStreamState = { sessionId: owned.sessionId, sdkSessionId: '', snapshot: owned,
    startedAt: owned.startedAt, lastEventTime: Date.now(), abortController: new AbortController(),
    accumulatedText: owned.streamingContent, accumulatedReasoning: owned.streamingReasoning,
    streamingBlocksArray: owned.streamingBlocks, toolUsesArray: owned.toolUses, toolResultsArray: owned.toolResults,
    toolOutputAccumulated: owned.streamingToolOutput, toolTimeoutInfo: null, isIdleTimeout: false, sequence: 0,
    eventLog: [], runtimeListeners: new Set() };
  // Metadata must not retain a second, stale content checkpoint after subsequent appends.
  state.snapshot = { ...owned, streamingContent: '', streamingReasoning: '', streamingToolOutput: '', streamingBlocks: [], toolUses: [], toolResults: [] };
  return state;
}

/** One generation's document. Applying background deltas never materializes a UI snapshot. */
export class StreamDocument {
  private state: ServerStreamState;
  private decoder = new DeltaEventDecoder();
  private cachedView: SessionStreamSnapshot | null = null;
  appliedSeq = 0;
  constructor(readonly identity: StreamIdentity, startedAt: number) {
    this.state = fromSnapshot(emptyStreamSnapshot(identity.sessionId, startedAt));
  }

  applyBatch(batch: unknown, subscriptionEpoch: string): CanonicalRuntimeEvent[] {
    const result = this.decoder.accept(batch, { ...this.identity, subscriptionEpoch, appliedSeq: this.appliedSeq });
    for (const event of result.events) {
      if (event.type === 'stream_terminal') {
        const terminal = parseTerminalState(event.data)!; // Decoder validates every terminal before any event is applied.
        if (terminal.phase === 'error') this.state.streamingBlocksArray = this.state.streamingBlocksArray.filter(block => block.id !== `retry-${this.identity.sessionId}`);
        markBlocksComplete(this.state);
        this.state.snapshot = { ...this.state.snapshot, ...terminal,
          finalMessageContent: assembleFinalContent(this.state, this.state.accumulatedText) || null };
      } else applyIncrementalRuntimeEvent(this.state, event);
    }
    this.appliedSeq = result.throughSeq;
    if (result.events.length) this.cachedView = null;
    return result.events;
  }

  replaceSnapshot(snapshot: unknown, throughSeq: number): void {
    if (!Number.isSafeInteger(throughSeq) || throughSeq < 0 || !isStreamSnapshot(snapshot, this.identity.sessionId)) throw new Error('Invalid recovery checkpoint');
    this.state = fromSnapshot(snapshot);
    this.decoder.reset();
    this.appliedSeq = throughSeq;
    this.cachedView = null;
  }

  /** Preserve the last applied checkpoint; interruption is not a synthetic stream event. */
  interrupt(interruptedAt: number): void {
    this.decoder.reset();
    markBlocksComplete(this.state);
    this.state.snapshot = { ...this.state.snapshot, phase: 'error', completedAt: interruptedAt,
      error: null, errorCode: 'chat.error.streamInterrupted', errorParams: null,
      pendingPermission: null, permissionResolved: null, pendingQuestions: [], statusText: undefined,
      finalMessageContent: assembleFinalContent(this.state, this.state.accumulatedText) || null };
    this.cachedView = null;
  }

  view(): SessionStreamSnapshot {
    return this.cachedView ??= structuredClone(buildServerSnapshot(this.state));
  }

  get metrics(): ReturnType<typeof getIncrementalMetrics> { return getIncrementalMetrics(this.state); }
  get fragmentBytes(): number { return this.decoder.bufferedBytes; }
}
