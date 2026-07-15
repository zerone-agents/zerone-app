import type { SSEEvent, StreamingBlock, SessionStreamSnapshot, ToolUseInfo, ToolResultInfo } from '@/types';

export interface RuntimeStreamEvent {
  seq: number;
  startedAt: number;
  event: SSEEvent;
}

/** server 侧 stream 状态核心字段（与 ActiveStream 的共享部分同构） */
export interface ServerStreamState {
  sessionId: string;
  sdkSessionId: string;
  snapshot: SessionStreamSnapshot;
  subscribers: Map<string, Subscriber>;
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

export interface Subscriber {
  id: string;
  controller: ReadableStreamDefaultController;
}

export const STREAM_IDLE_TIMEOUT_MS = 3_600_000;
export const GC_DELAY_MS = 5 * 60 * 1000;
export const EVENT_LOG_LIMIT = 256;
