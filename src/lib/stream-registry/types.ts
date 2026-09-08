import type { AgentRuntimeEvent, StreamingBlock, SessionStreamSnapshot, ToolUseInfo, ToolResultInfo } from '@/types';

export interface RuntimeStreamEvent {
  generationId: string;
  seq: number;
  startedAt: number;
  event: CanonicalRuntimeEvent | RuntimeFragment;
}

export interface RuntimeTerminal { type: 'stream_terminal'; data: string }
export type CanonicalRuntimeEvent = AgentRuntimeEvent | RuntimeTerminal;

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
