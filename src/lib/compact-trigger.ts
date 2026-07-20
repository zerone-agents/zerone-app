import { consumeSSEStream } from '@/hooks/useSSEStream';
import type { SSECallbacks } from '@/hooks/useSSEStream';
import type { ActiveStream } from './stream-session-manager/stream-blocks';
import {
  getStreamsMap,
  buildSnapshot,
  emit,
  scheduleGC,
  markBlocksComplete,
  updateOrCreateCompactBlock,
} from './stream-session-manager/stream-blocks';

export async function triggerCompact(sessionId: string, displayMessage?: string): Promise<void> {
  const map = getStreamsMap();
  const existing = map.get(sessionId);
  if (existing && existing.snapshot.phase === 'active') {
    existing.abortController.abort();
  }

  const abortController = new AbortController();

  const stream: ActiveStream = {
    sessionId,
    abortController,
    snapshot: {
      sessionId,
      phase: 'active',
      streamingContent: '',
      streamingReasoning: '',
      streamingBlocks: [],
      toolUses: [],
      toolResults: [],
      streamingToolOutput: '',
      statusText: 'Compressing context...',
      pendingPermission: null,
      permissionResolved: null,
      startedAt: Date.now(),
      completedAt: null,
      error: null,
      errorCode: null,
      errorParams: null,
      finalMessageContent: null,
      pendingQuestions: [],
    },
    idleCheckTimer: null,
    lastEventTime: Date.now(),
    gcTimer: null,
    accumulatedText: '',
    accumulatedReasoning: '',
    streamingBlocksArray: [],
    toolUsesArray: [],
    toolResultsArray: [],
    toolOutputAccumulated: '',
    toolTimeoutInfo: null,
    isIdleTimeout: false,
    isUserStopped: false,
    sendMessageFn: null,
    _emitRafId: null,
  };

  map.set(sessionId, stream);
  emit(stream, 'phase-changed');

  const callbacks: SSECallbacks = {
    onText: () => {},
    onReasoning: () => {},
    onToolUse: () => {},
    onToolResult: () => {},
    onToolOutput: () => {},
    onToolProgress: () => {},
    onCompact: (data) => {
      stream.lastEventTime = Date.now();
      updateOrCreateCompactBlock(stream, data.phase, data.text, data.summary);
      const lastBlock = stream.streamingBlocksArray[stream.streamingBlocksArray.length - 1];
      if (lastBlock?.type === 'compact') {
        stream.snapshot = {
          ...stream.snapshot,
          statusText: lastBlock.isStreaming
            ? 'Compressing context...'
            : (lastBlock.compactSummary ? 'Context compressed' : undefined),
        };
      }
      emit(stream, 'snapshot-updated');
    },
    onStatus: () => {},
    onPermissionRequest: () => {},
    onToolTimeout: () => {},
    onModeChanged: () => {},
    onTaskUpdate: () => {},
    onKeepAlive: () => {},
    onError: (accumulated) => {
      stream.snapshot = {
        ...stream.snapshot,
        error: accumulated,
      };
    },
  };

  try {
    const response = await fetch('/api/chat/compact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, displayMessage }),
      signal: abortController.signal,
    });

    if (!response.ok) {
      const err = await response.json().catch(() => ({ error: response.statusText }));
      if (err.error === 'NO_SDK_SESSION') {
        stream.snapshot = {
          ...buildSnapshot(stream),
          phase: 'error',
          completedAt: Date.now(),
          error: 'Nothing to compact yet',
          errorCode: 'compact.noHistory',
          errorParams: null,
          finalMessageContent: null,
          pendingQuestions: [],
          statusText: undefined,
          pendingPermission: null,
          permissionResolved: null,
        };
        emit(stream, 'completed');
        scheduleGC(stream);
        return;
      }
      throw new Error(err.error || `Compact failed (${response.status})`);
    }

    const reader = response.body?.getReader();
    if (!reader) throw new Error('No response stream');

    await consumeSSEStream(reader, callbacks);

    markBlocksComplete(stream);
    stream.snapshot = {
      ...buildSnapshot(stream),
      phase: 'completed',
      completedAt: Date.now(),
      errorCode: null,
      errorParams: null,
      finalMessageContent: null,
      pendingQuestions: [],
      statusText: undefined,
      pendingPermission: null,
      permissionResolved: null,
    };
    emit(stream, 'completed');
    scheduleGC(stream);
  } catch (error) {
    const isAbort = error instanceof DOMException && error.name === 'AbortError';
    if (!isAbort) {
      console.error('[compact-trigger] Error:', error);
    }
    stream.snapshot = {
      ...buildSnapshot(stream),
      phase: 'error',
      completedAt: Date.now(),
      error: error instanceof Error ? error.message : String(error),
      errorCode: null,
      errorParams: null,
      finalMessageContent: null,
      pendingQuestions: [],
      statusText: undefined,
      pendingPermission: null,
      permissionResolved: null,
    };
    emit(stream, 'completed');
    scheduleGC(stream);
  }
}
