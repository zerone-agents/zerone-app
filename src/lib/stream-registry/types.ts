import type { AgentRuntimeEvent, StreamingBlock, SessionStreamSnapshot, ToolUseInfo, ToolResultInfo } from '@/types';
import type { ProjectionClock } from '../live-stream/projection-clock';

export interface RuntimeStreamEvent {
  generationId: string;
  seq: number;
  startedAt: number;
  event: CanonicalRuntimeEvent | RuntimeFragment;
}

export interface RuntimeTerminal { type: 'stream_terminal'; data: string }
export type CanonicalRuntimeEvent = (AgentRuntimeEvent | RuntimeTerminal) & { projectionClock?: ProjectionClock };

/** One original event, encoded as JSON, split before assigning canonical sequence numbers. */
export interface RuntimeFragment {
  type: 'runtime_fragment';
  data: string;
  fragmentId: string;
  partIndex: number;
  partCount: number;
}

/** server 侧 stream 状态核心字段（与 ActiveStream 的共享部分同构） */
export interface ServerStreamState {
  projectionClock?: ProjectionClock;
  sessionId: string;
  sdkSessionId: string;
  snapshot: SessionStreamSnapshot;
  abortController: AbortController;
  lastEventTime: number;
  startedAt: number;
  accumulatedText: string;
  accumulatedReasoning: string;
  streamingBlocksArray: StreamingBlock[];
  toolUsesArray: ToolUseInfo[];
  toolResultsArray: ToolResultInfo[];
  /** Per-id count of in-flight top-level tool calls across turns (handles reused tool IDs). */
  pendingToolUseCounts?: Map<string, number>;
  /** Top-level tool_use_pending IDs awaiting confirmation by a matching tool_use event. */
  pendingToolUsePreviews?: Set<string>;
  toolOutputAccumulated: string;
  toolTimeoutInfo: { toolName: string; elapsedSeconds: number } | null;
  isIdleTimeout: boolean;
  sequence: number;
  eventLog: RuntimeStreamEvent[];
  runtimeListeners: Set<(event: RuntimeStreamEvent) => void>;
}

export const STREAM_IDLE_TIMEOUT_MS = 3_600_000;
export const GC_DELAY_MS = 5 * 60 * 1000;
export const EVENT_LOG_LIMIT = 256;
