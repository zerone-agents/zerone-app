import { consumeSSEStream } from '@/hooks/useSSEStream';
import type { StreamEventListener, SessionStreamSnapshot } from '@/types';
import type { ActiveStream, StartStreamParams } from './stream-session-manager/stream-blocks';
import {
  buildSnapshot,
  emit,
  scheduleGC,
  cleanupTimers,
  markBlocksComplete,
  getStreamsMap,
  getListenersMap,
  STREAM_IDLE_TIMEOUT_MS,
} from './stream-session-manager/stream-blocks';
import { createEventHandlers } from './stream-session-manager/event-handlers';
import { assembleFinalContent } from './stream-session-manager/final-content';

export type { ActiveStream } from './stream-session-manager/stream-blocks';
export type { StartStreamParams } from './stream-session-manager/stream-blocks';

function startPowerBlocker(sessionId: string): void {
  if (typeof window !== 'undefined' && window.electronAPI?.stream?.powerBlockerStart) {
    window.electronAPI.stream.powerBlockerStart(sessionId).catch(() => {});
  }
}

function stopPowerBlocker(sessionId: string): void {
  if (typeof window !== 'undefined' && window.electronAPI?.stream?.powerBlockerStop) {
    window.electronAPI.stream.powerBlockerStop(sessionId).catch(() => {});
  }
}

export function startStream(params: StartStreamParams): void {
  console.log('startStream')
  const map = getStreamsMap();
  const existing = map.get(params.sessionId);

  if (existing && existing.snapshot.phase === 'active') {
    existing.isUserStopped = true;
    existing.abortController.abort();
    cleanupTimers(existing);
  }

  const abortController = new AbortController();

  const stream: ActiveStream = {
    sessionId: params.sessionId,
    abortController,
    snapshot: {
      sessionId: params.sessionId,
      phase: 'active',
      streamingContent: '',
      streamingReasoning: '',
      streamingBlocks: [],
      toolUses: [],
      toolResults: [],
      streamingToolOutput: '',
      statusText: undefined,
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
    sendMessageFn: params.sendMessageFn ?? null,
    _emitRafId: null,
  };

  map.set(params.sessionId, stream);
  emit(stream, 'phase-changed');
  startPowerBlocker(params.sessionId);

  runStream(stream, params).catch((err) => { console.error('[stream] runStream failed:', err); });
}

async function runStream(stream: ActiveStream, params: StartStreamParams): Promise<void> {
  const markActive = () => { stream.lastEventTime = Date.now(); };

  // Idle timeout is now owned by the server-side StreamRegistry (src/lib/stream-registry.ts),
  // which aborts the SSE response when no events arrive within STREAM_IDLE_TIMEOUT_MS.
  // The renderer keeps the isIdleTimeout flag + STREAM_IDLE_TIMEOUT_MS import for the
  // catch-block error message that fires when the server-initiated abort reaches us.

  let effectiveContent = params.content;
  if (params.pendingImageNotices && params.pendingImageNotices.length > 0) {
    const notices = params.pendingImageNotices.join('\n\n');
    effectiveContent = `${notices}\n\n---\n\n${params.content}`;
  }

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id: params.sessionId,
        content: effectiveContent,
        mode: params.mode,
        model: params.model,
        provider_id: params.providerId,
        ...(params.files && params.files.length > 0 ? { files: params.files } : {}),
        ...(params.userPromptAppend ? { userPromptAppend: params.userPromptAppend } : {}),
        ...(params.autoTrigger ? { autoTrigger: true } : {}),
        ...(params.effort ? { effort: params.effort } : {}),
        ...(params.thinking ? { thinking: params.thinking } : {}),
        ...(params.displayOverride ? { displayOverride: params.displayOverride } : {}),
      }),
      signal: stream.abortController.signal,
    });

    if (!response.ok) {
      const err = await response.json().catch(() => ({ error: response.statusText }));
      if (err.code === 'SESSION_BUSY') {
        throw Object.assign(new Error(err.error), { code: 'SESSION_BUSY' });
      }
      throw new Error(err.error || `Failed to send message (${response.status})`);
    }

    const reader = response.body?.getReader();
    if (!reader) throw new Error('No response stream');

    let backendStopped = false;
    const callbacks = createEventHandlers({ stream, params, markActive, onStop: () => { backendStopped = true; } });
    const result = await consumeSSEStream(reader, callbacks);

    // If the SSE channel closed but the backend agent is still active, we
    // hit a network/dev-server timeout rather than a normal completion. Enter
    // the reconnect path instead of treating the stream as finished.
    if (stream.snapshot.phase === 'active') {
      stream.snapshot = {
        ...buildSnapshot(stream),
        phase: 'reconnecting',
        statusText: 'reconnecting',
        pendingPermission: null,
        permissionResolved: null,
      };
      cleanupTimers(stream);
      emit(stream, 'phase-changed');
      attemptReconnect(stream, params).then((reconnected) => {
        if (!reconnected) {
          console.warn('[stream] reconnect did not resume stream — terminal state applied');
        }
      }).catch((err) => {
        console.error('[stream] reconnect failed unexpectedly:', err);
      });
      return;
    }

    const messageContent = assembleFinalContent(stream, result.accumulated);

    const completionPhase = backendStopped ? 'stopped' : 'completed';

    markBlocksComplete(stream);
    stream.snapshot = {
      ...buildSnapshot(stream),
      phase: completionPhase,
      completedAt: Date.now(),
      errorCode: null,
      errorParams: null,
      finalMessageContent: messageContent || null,
      pendingQuestions: [],
      statusText: undefined,
      pendingPermission: null,
      permissionResolved: null,
    };
    stream.accumulatedText = '';
    stream.accumulatedReasoning = '';
    stream.toolUsesArray = [];
    stream.toolResultsArray = [];
    stream.toolOutputAccumulated = '';

    cleanupTimers(stream);
    emit(stream, 'completed');
    stopPowerBlocker(stream.sessionId);
    scheduleGC(stream);

    window.dispatchEvent(new CustomEvent('refresh-file-tree'));

  } catch (error) {
    cleanupTimers(stream);

    const isAbort = error instanceof DOMException && error.name === 'AbortError';
    const isNetworkError = error instanceof TypeError;
    console.log('[stream] runStream disconnect cause sessionId:', stream.sessionId, {
      isAbort,
      isNetworkError,
      isUserStopped: stream.isUserStopped,
      phase: stream.snapshot.phase,
      error: error instanceof Error ? error.message : String(error),
    });

    if (error instanceof DOMException && error.name === 'AbortError') {
      if (stream.isIdleTimeout) {
        const idleSecs = Math.round(STREAM_IDLE_TIMEOUT_MS / 1000);

        stream.snapshot = {
          ...buildSnapshot(stream),
          phase: 'error',
          completedAt: Date.now(),
          error: `Stream idle timeout (${idleSecs}s)`,
          errorCode: 'streamError.idleTimeout',
          errorParams: { seconds: idleSecs },
          finalMessageContent: null,
          pendingQuestions: [],
          statusText: undefined,
          pendingPermission: null,
          permissionResolved: null,
        };
        stream.accumulatedText = '';
        stream.streamingBlocksArray = [];
        stream.toolUsesArray = [];
        stream.toolResultsArray = [];
        stream.toolOutputAccumulated = '';
        emit(stream, 'completed');
        fetch(`/api/chat/sessions/${encodeURIComponent(stream.sessionId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sdk_session_id: '' }),
        }).catch(err => console.warn('[stream] PATCH session:', err));
        stopPowerBlocker(stream.sessionId);
        scheduleGC(stream);
      } else if (stream.toolTimeoutInfo) {
        const timeoutInfo = stream.toolTimeoutInfo;
        const partialContent = stream.accumulatedText.trim()
          ? stream.accumulatedText.trim() + `\n\n*(tool ${timeoutInfo.toolName} timed out after ${timeoutInfo.elapsedSeconds}s)*`
          : null;

        stream.snapshot = {
          ...buildSnapshot(stream),
          phase: 'stopped',
          completedAt: Date.now(),
          finalMessageContent: partialContent,
          pendingQuestions: [],
          statusText: undefined,
          pendingPermission: null,
          permissionResolved: null,
        };
        stream.accumulatedText = '';
        stream.streamingBlocksArray = [];
        stream.toolUsesArray = [];
        stream.toolResultsArray = [];
        stream.toolOutputAccumulated = '';
        stream.toolTimeoutInfo = null;
        emit(stream, 'completed');
        stopPowerBlocker(stream.sessionId);
        scheduleGC(stream);

        if (stream.sendMessageFn) {
          const fn = stream.sendMessageFn;
          setTimeout(() => {
            fn(
              `The previous tool "${timeoutInfo.toolName}" timed out after ${timeoutInfo.elapsedSeconds} seconds. Please try a different approach to accomplish the task. Avoid repeating the same operation that got stuck.`
            );
          }, 500);
        }
      } else {
        const partialBlocks: Array<Record<string, unknown>> = [];
        const finalBlocks = stream.streamingBlocksArray;
        const finalToolUses = stream.toolUsesArray;
        for (const block of finalBlocks) {
          if (block.type === 'text') {
            if (block.content.trim()) partialBlocks.push({ type: 'text', text: block.content.trim() });
          } else if (block.type === 'reasoning') {
            partialBlocks.push({ type: 'reasoning', reasoning: block.content, duration: Math.ceil((block.durationMs ?? 0) / 1000) || undefined });
          } else if (block.type === 'tool_use' && !block.isPending) {
            const toolInfo = finalToolUses.find(t => t.id === block.toolId);
            partialBlocks.push({ type: 'tool_use', id: block.toolId!, name: block.toolName!, input: toolInfo?.input ?? {} });
          } else if (block.type === 'tool_result') {
            partialBlocks.push({ type: 'tool_result', tool_use_id: block.toolId!, content: block.content, ...(block.isError ? { is_error: true } : {}), ...(block.metadata !== undefined ? { metadata: block.metadata } : {}) });
          }
        }
        if (stream.accumulatedText.trim()) {
          partialBlocks.push({ type: 'text', text: stream.accumulatedText.trim() });
        }
        const partialContent = partialBlocks.length > 0 ? JSON.stringify(partialBlocks) : (stream.accumulatedText.trim() || null);

        // User explicitly stopped the stream (click stop button) — treat as
        // terminal. Otherwise this is a passive disconnect (browser/OS/dev
        // server closed the connection) and we should try to resume.
        if (stream.isUserStopped) {
          stream.snapshot = {
            ...buildSnapshot(stream),
            phase: 'stopped',
            completedAt: Date.now(),
            errorCode: null,
            errorParams: null,
            finalMessageContent: partialContent,
            pendingQuestions: [],
            statusText: undefined,
            pendingPermission: null,
            permissionResolved: null,
          };

          emit(stream, 'completed');
          stopPowerBlocker(stream.sessionId);
          scheduleGC(stream);
          return;
        }

        console.log('[stream] passive disconnect detected, attempting reconnect sessionId:', stream.sessionId);
        stream.snapshot = {
          ...buildSnapshot(stream),
          phase: 'reconnecting',
          statusText: 'reconnecting',
          pendingPermission: null,
          permissionResolved: null,
        };
        emit(stream, 'phase-changed');

        attemptReconnect(stream, params).then((reconnected) => {
          if (!reconnected) {
            console.warn('[stream] reconnect did not resume stream — terminal state applied');
          }
        }).catch((err) => {
          console.error('[stream] reconnect failed unexpectedly:', err);
        });
        return;
      }
    } else {
      const errMsg = error instanceof Error ? error.message : 'Unknown error';
      const isSessionBusy = (error as { code?: string })?.code === 'SESSION_BUSY';

      // Unexpected disconnect: not user-aborted, not a known server rejection,
      // and the AbortController is still armed. Attempt reconnection with
      // exponential backoff instead of surfacing an error.
      if (!stream.abortController.signal.aborted && !isSessionBusy) {
        stream.snapshot = {
          ...buildSnapshot(stream),
          phase: 'reconnecting',
          statusText: 'reconnecting',
          pendingPermission: null,
          permissionResolved: null,
        };
        emit(stream, 'phase-changed');

        attemptReconnect(stream, params).then((reconnected) => {
          // attemptReconnect is responsible for terminal snapshot transitions
          // (completed/stopped/error) on every path. This callback only logs.
          if (!reconnected) {
            console.warn('[stream] reconnect did not resume stream — terminal state applied');
          }
        }).catch((err) => {
          console.error('[stream] reconnect failed unexpectedly:', err);
        });
        return;
      }

      stream.snapshot = {
        ...buildSnapshot(stream),
        phase: 'error',
        completedAt: Date.now(),
        error: errMsg,
        errorCode: isSessionBusy ? 'streamError.sessionBusy' : 'streamError.general',
        errorParams: isSessionBusy ? null : { message: errMsg },
        finalMessageContent: null,
        pendingQuestions: [],
        statusText: undefined,
        pendingPermission: null,
        permissionResolved: null,
      };
      stream.accumulatedText = '';
      stream.streamingBlocksArray = [];
      stream.toolUsesArray = [];
      stream.toolResultsArray = [];
      stream.toolOutputAccumulated = '';
      emit(stream, 'completed');
      stopPowerBlocker(stream.sessionId);
      scheduleGC(stream);
    }
  }
}

const RECONNECT_DELAYS = [100, 500, 1000, 2000, 4000, 8000, 16000, 30000];

/**
 * Attempt to resume a stream after an unexpected disconnect.
 *
 * Polls `/stream-status` then re-attaches via the resume endpoint. Returns
 * true if the stream was reattached and consumed to completion, false if the
 * stream had already ended or all retries were exhausted. Always leaves the
 * stream in a terminal snapshot state (completed/stopped/error) before
 * returning — callers must NOT mutate the snapshot after this resolves.
 */
async function attemptReconnect(stream: ActiveStream, params: StartStreamParams): Promise<boolean> {
  const sessionId = stream.sessionId;
  console.log('[stream] attemptReconnect start sessionId:', sessionId);

  for (let attempt = 0; attempt < RECONNECT_DELAYS.length; attempt++) {
    if (stream.abortController.signal.aborted) return false;

    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, RECONNECT_DELAYS[attempt]);
      // Allow abort to cancel the wait early.
      stream.abortController.signal.addEventListener(
        'abort',
        () => { clearTimeout(timer); resolve(); },
        { once: true },
      );
    });
    if (stream.abortController.signal.aborted) return false;

    try {
      // Check whether the server-side agent is still running.
      const statusRes = await fetch(
        `/api/chat/sessions/${encodeURIComponent(sessionId)}/stream-status`,
        { signal: stream.abortController.signal },
      );
      if (!statusRes.ok) {
        // Transient HTTP error — try next backoff.
        continue;
      }
      const status = await statusRes.json() as { active?: boolean };
      console.log('[stream] attemptReconnect attempt', attempt, 'status:', status.active);

      if (!status.active) {
        // Stream ended while we were disconnected — finalize from current
        // accumulated state. The agent already wrote the final assistant row
        // to the DB; the renderer will sync via the completed event +
        // fetchMessagesWithRetry.
        markBlocksComplete(stream);
        stream.snapshot = {
          ...buildSnapshot(stream),
          phase: 'completed',
          completedAt: Date.now(),
          statusText: undefined,
          pendingPermission: null,
          permissionResolved: null,
        };
        cleanupTimers(stream);
        emit(stream, 'completed');
        stopPowerBlocker(stream.sessionId);
        scheduleGC(stream);
        return false;
      }

      // Stream still active — re-attach via the resume endpoint.
      const res = await fetch(
        `/api/chat/sessions/${encodeURIComponent(sessionId)}/stream`,
        { signal: stream.abortController.signal },
      );
      if (!res.ok) continue;

      const reader = res.body?.getReader();
      if (!reader) continue;

      console.log('[stream] attemptReconnect resuming via /stream sessionId:', sessionId);

      // Resume live streaming. The first event from the resume endpoint is a
      // snapshot sync (handled by Task 7) — mark us active again before
      // consuming so UI exits the reconnecting phase immediately.
      stream.snapshot = {
        ...buildSnapshot(stream),
        phase: 'active',
        statusText: undefined,
      };
      emit(stream, 'phase-changed');
      startPowerBlocker(sessionId);

      const callbacks = createEventHandlers({
        stream,
        params,
        markActive: () => { stream.lastEventTime = Date.now(); },
      });

      // Blocks until the resumed stream ends.
      const result = await consumeSSEStream(reader, callbacks);
      const messageContent = assembleFinalContent(stream, result.accumulated);

      markBlocksComplete(stream);
      stream.snapshot = {
        ...buildSnapshot(stream),
        phase: 'completed',
        completedAt: Date.now(),
        errorCode: null,
        errorParams: null,
        finalMessageContent: messageContent || null,
        pendingQuestions: [],
        statusText: undefined,
        pendingPermission: null,
        permissionResolved: null,
      };
      stream.accumulatedText = '';
      stream.accumulatedReasoning = '';
      stream.toolUsesArray = [];
      stream.toolResultsArray = [];
      stream.toolOutputAccumulated = '';

      cleanupTimers(stream);
      emit(stream, 'completed');
      stopPowerBlocker(stream.sessionId);
      scheduleGC(stream);

      window.dispatchEvent(new CustomEvent('refresh-file-tree'));
      return true;
    } catch (err) {
      if (stream.abortController.signal.aborted) return false;
      // Network error again — loop to next backoff.
      console.warn(`[stream] reconnect attempt ${attempt + 1} failed:`, err);
    }
  }

  // Exhausted all retries — surface as a recoverable error so the user can
  // retry manually.
  stream.snapshot = {
    ...buildSnapshot(stream),
    phase: 'error',
    completedAt: Date.now(),
    error: 'Reconnect failed',
    errorCode: 'streamError.reconnectFailed',
    errorParams: null,
    finalMessageContent: null,
    pendingQuestions: [],
    statusText: undefined,
    pendingPermission: null,
    permissionResolved: null,
  };
  emit(stream, 'completed');
  stopPowerBlocker(stream.sessionId);
  scheduleGC(stream);
  return false;
}

export async function resumeStream(
  sessionId: string,
  params: StartStreamParams,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return false;
  console.log('[stream] resumeStream start sessionId:', sessionId);

  const map = getStreamsMap();
  if (map.has(sessionId)) return false;

  let statusRes;
  try {
    statusRes = await fetch(`/api/chat/sessions/${encodeURIComponent(sessionId)}/stream-status`);
  } catch {
    return false;
  }
  if (signal?.aborted) return false;
  if (!statusRes.ok) return false;

  let status: { active?: boolean; startedAt?: number };
  try {
    status = await statusRes.json();
  } catch {
    return false;
  }
  if (!status.active) {
    console.log('[stream] resumeStream not active, skipping sessionId:', sessionId);
    return false;
  }
  console.log('[stream] resumeStream active, resuming sessionId:', sessionId);

  const abortController = new AbortController();
  const onExternalAbort = () => { abortController.abort(); };
  signal?.addEventListener('abort', onExternalAbort, { once: true });

  const stream: ActiveStream = {
    sessionId,
    abortController,
    snapshot: {
      sessionId,
      phase: 'reconnecting',
      streamingContent: '',
      streamingReasoning: '',
      streamingBlocks: [],
      toolUses: [],
      toolResults: [],
      streamingToolOutput: '',
      statusText: 'reconnecting',
      pendingPermission: null,
      permissionResolved: null,
      startedAt: status.startedAt || Date.now(),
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
    sendMessageFn: params.sendMessageFn ?? null,
    _emitRafId: null,
  };

  map.set(sessionId, stream);
  emit(stream, 'phase-changed');
  startPowerBlocker(sessionId);

  try {
    const res = await fetch(`/api/chat/sessions/${encodeURIComponent(sessionId)}/stream`, {
      signal: abortController.signal,
    });
    if (!res.ok) {
      map.delete(sessionId);
      stopPowerBlocker(sessionId);
      return false;
    }

    const reader = res.body?.getReader();
    if (!reader) {
      map.delete(sessionId);
      stopPowerBlocker(sessionId);
      return false;
    }

    stream.snapshot = {
      ...buildSnapshot(stream),
      phase: 'active',
      statusText: undefined,
    };
    emit(stream, 'phase-changed');

    const callbacks = createEventHandlers({
      stream,
      params,
      markActive: () => { stream.lastEventTime = Date.now(); },
    });

    const result = await consumeSSEStream(reader, callbacks);
    const messageContent = assembleFinalContent(stream, result.accumulated);

    markBlocksComplete(stream);
    stream.snapshot = {
      ...buildSnapshot(stream),
      phase: 'completed',
      completedAt: Date.now(),
      errorCode: null,
      errorParams: null,
      finalMessageContent: messageContent || null,
      pendingQuestions: [],
      statusText: undefined,
      pendingPermission: null,
      permissionResolved: null,
    };
    stream.accumulatedText = '';
    stream.accumulatedReasoning = '';
    stream.toolUsesArray = [];
    stream.toolResultsArray = [];
    stream.toolOutputAccumulated = '';

    cleanupTimers(stream);
    emit(stream, 'completed');
    stopPowerBlocker(sessionId);
    scheduleGC(stream);

    window.dispatchEvent(new CustomEvent('refresh-file-tree'));
    return true;
  } catch (error) {
    const isAbort = error instanceof DOMException && error.name === 'AbortError';
    const isNetworkError = error instanceof TypeError;
    console.log('[stream] resumeStream disconnect cause sessionId:', sessionId, {
      isAbort,
      isNetworkError,
      isUserStopped: stream?.isUserStopped,
      phase: stream?.snapshot.phase,
      error: error instanceof Error ? error.message : String(error),
    });

    if (abortController.signal.aborted) {
      map.delete(sessionId);
      stopPowerBlocker(sessionId);
      return false;
    }
    console.error('[stream] resumeStream failed:', error);
    map.delete(sessionId);
    stopPowerBlocker(sessionId);
    return false;
  } finally {
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function stopStream(sessionId: string): Promise<void> {
  const stream = getStreamsMap().get(sessionId);
  if (!stream) return;
  if (stream.snapshot.phase !== 'active' && stream.snapshot.phase !== 'reconnecting') return;

  stream.isUserStopped = true;
  console.log('[stream] stopStream user stopped sessionId:', sessionId, 'phase:', stream.snapshot.phase);

  // Abort any in-flight reconnect attempts immediately so background work stops.
  if (stream.snapshot.phase === 'reconnecting') {
    stream.abortController.abort();
    return;
  }

  try {
    await fetch('/api/chat/interrupt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    });
  } catch (err) {
    console.warn('[stream] interrupt request failed:', err);
  }

  setTimeout(() => {
    if (stream.snapshot.phase === 'active') {
      stream.abortController.abort();
    }
  }, 10_000);
}

export function subscribe(sessionId: string, listener: StreamEventListener): () => void {
  const listenersMap = getListenersMap();
  let listeners = listenersMap.get(sessionId);
  if (!listeners) {
    listeners = new Set();
    listenersMap.set(sessionId, listeners);
  }
  listeners.add(listener);

  return () => {
    listeners!.delete(listener);
    if (listeners!.size === 0) {
      listenersMap.delete(sessionId);
    }
  };
}

export function getSnapshot(sessionId: string): SessionStreamSnapshot | null {
  const stream = getStreamsMap().get(sessionId);
  if (!stream) return null;
  if (stream.snapshot.startedAt === 0) return null;
  return stream.snapshot;
}

export function isStreamActive(sessionId: string): boolean {
  const stream = getStreamsMap().get(sessionId);
  return stream?.snapshot.phase === 'active' || false;
}

export function getActiveSessionIds(): string[] {
  const ids: string[] = [];
  for (const [id, stream] of getStreamsMap()) {
    if (stream.snapshot.phase === 'active') {
      ids.push(id);
    }
  }
  return ids;
}

export async function respondToPermission(
  sessionId: string,
  decision: 'allow' | 'allow_session' | 'deny',
  updatedInput?: Record<string, unknown>,
  denyMessage?: string,
): Promise<void> {
  const stream = getStreamsMap().get(sessionId);
  if (!stream || !stream.snapshot.pendingPermission) return;

  const perm = stream.snapshot.pendingPermission;

  const body = {
    permissionRequestId: perm.permissionRequestId,
    decision: decision === 'deny'
      ? { behavior: 'deny' as const, message: denyMessage }
      : {
        behavior: 'allow' as const,
        ...(decision === 'allow_session' && perm.suggestions
          ? { updatedPermissions: perm.suggestions }
          : {}),
        ...(updatedInput ? { updatedInput } : {}),
      },
  };

  stream.snapshot = {
    ...stream.snapshot,
    permissionResolved: decision === 'deny' ? 'deny' : 'allow',
  };
  emit(stream, 'snapshot-updated');

  try {
    await fetch('/api/chat/permission', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    console.warn('[stream] permission response failed:', err);
  }

  const answeredId = perm.permissionRequestId;
  setTimeout(() => {
    if (stream.snapshot.pendingPermission?.permissionRequestId === answeredId) {
      stream.snapshot = {
        ...stream.snapshot,
        pendingPermission: null,
        permissionResolved: null,
      };
      emit(stream, 'snapshot-updated');
    }
  }, 1000);
}

export function clearSnapshot(sessionId: string): void {
  const stream = getStreamsMap().get(sessionId);
  if (stream && stream.snapshot.phase !== 'active') {
    if (stream.gcTimer) clearTimeout(stream.gcTimer);
    stream.snapshot = {
      ...stream.snapshot,
      startedAt: 0,
      finalMessageContent: null,
      pendingQuestions: [],
    };
  }
}
