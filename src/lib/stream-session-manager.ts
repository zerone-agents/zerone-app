import type { SessionStreamSnapshot } from '@/types';
import type { ActiveStream, StartStreamParams } from './stream-session-manager/stream-blocks';
import {
  buildSnapshot,
  cleanupTimers,
  getStreamsMap,
  scheduleGC,
} from './stream-session-manager/stream-blocks';
import { assembleFinalContent } from './stream-session-manager/final-content';
import {
  refreshChatWebSocketSubscription,
  resetChatWebSocketSequence,
  subscribeChatWebSocket,
} from './runtime-websocket-client';
import {
  getSessionSnapshot,
  getSessionSequence,
  getSessionStreamSummaries,
  removeSessionSnapshot,
  setSessionSnapshot,
} from './session-stream-store';

export type { ActiveStream, StartStreamParams } from './stream-session-manager/stream-blocks';

const websocketSubscriptions = new Map<string, () => void>();

function startPowerBlocker(sessionId: string): void {
  if (typeof window !== 'undefined') {
    window.electronAPI?.stream?.powerBlockerStart?.(sessionId).catch(() => {});
  }
}

function stopPowerBlocker(sessionId: string): void {
  if (typeof window !== 'undefined') {
    window.electronAPI?.stream?.powerBlockerStop?.(sessionId).catch(() => {});
  }
}

function createLocalStream(
  sessionId: string,
  phase: 'active' | 'reconnecting',
  startedAt: number,
  sendMessageFn?: StartStreamParams['sendMessageFn'],
): ActiveStream {
  return {
    sessionId,
    abortController: new AbortController(),
    snapshot: {
      sessionId,
      phase,
      streamingContent: '',
      streamingReasoning: '',
      streamingBlocks: [],
      toolUses: [],
      toolResults: [],
      streamingToolOutput: '',
      statusText: phase === 'reconnecting' ? 'reconnecting' : undefined,
      pendingPermission: null,
      permissionResolved: null,
      startedAt,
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
    sendMessageFn: sendMessageFn ?? null,
    _emitRafId: null,
  };
}

function finishLocalStream(stream: ActiveStream): void {
  cleanupTimers(stream);
  stopPowerBlocker(stream.sessionId);
  websocketSubscriptions.get(stream.sessionId)?.();
  websocketSubscriptions.delete(stream.sessionId);
  scheduleGC(stream);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('refresh-file-tree'));
  }
}

/**
 * Finalize a client-side stream that remains active after the backend reports
 * the session idle. This recovers from a missed terminal WebSocket snapshot.
 */
export function recoverStaleStream(sessionId: string): boolean {
  const stream = getStreamsMap().get(sessionId);
  if (!stream || (stream.snapshot.phase !== 'active' && stream.snapshot.phase !== 'reconnecting')) {
    return false;
  }

  const finalMessageContent = stream.snapshot.finalMessageContent
    ?? (assembleFinalContent({
      sessionId,
      accumulatedText: stream.accumulatedText,
      accumulatedReasoning: stream.accumulatedReasoning,
      streamingBlocksArray: stream.streamingBlocksArray,
      toolUsesArray: stream.toolUsesArray,
      toolResultsArray: stream.toolResultsArray,
      toolOutputAccumulated: stream.toolOutputAccumulated,
      toolTimeoutInfo: stream.toolTimeoutInfo,
      isIdleTimeout: stream.isIdleTimeout,
    }, stream.snapshot.streamingContent) || null);

  stream.snapshot = {
    ...stream.snapshot,
    phase: 'completed',
    statusText: undefined,
    completedAt: Date.now(),
    finalMessageContent,
  };
  setSessionSnapshot(sessionId, getSessionSequence(sessionId), stream.snapshot);
  finishLocalStream(stream);
  return true;
}

export function createUserStoppedSnapshot(snapshot: SessionStreamSnapshot): SessionStreamSnapshot {
  const finalMessageContent = snapshot.finalMessageContent
    ?? (assembleFinalContent({
      sessionId: snapshot.sessionId,
      accumulatedText: snapshot.streamingContent,
      accumulatedReasoning: snapshot.streamingReasoning,
      streamingBlocksArray: snapshot.streamingBlocks,
      toolUsesArray: snapshot.toolUses,
      toolResultsArray: snapshot.toolResults,
      toolOutputAccumulated: snapshot.streamingToolOutput,
      toolTimeoutInfo: null,
      isIdleTimeout: false,
    }, snapshot.streamingContent) || null);

  return {
    ...snapshot,
    phase: 'stopped',
    statusText: undefined,
    completedAt: Date.now(),
    isUserStopped: true,
    finalMessageContent,
  };
}

function applyWebSocketSnapshot(
  stream: ActiveStream,
  snapshot: SessionStreamSnapshot,
  sequence: number,
): void {
  if (snapshot.startedAt && stream.snapshot.startedAt && snapshot.startedAt < stream.snapshot.startedAt) {
    console.warn('[stream-trace] manager drop older generation', {
      sessionId: stream.sessionId,
      seq: sequence,
      incomingStartedAt: snapshot.startedAt,
      currentStartedAt: stream.snapshot.startedAt,
    });
    return;
  }
  if (!setSessionSnapshot(stream.sessionId, sequence, snapshot)) {
    console.warn('[stream-trace] manager store rejected snapshot', {
      sessionId: stream.sessionId,
      seq: sequence,
      phase: snapshot.phase,
      startedAt: snapshot.startedAt,
    });
    return;
  }

  stream.snapshot = snapshot;
  stream.accumulatedText = snapshot.streamingContent;
  stream.accumulatedReasoning = snapshot.streamingReasoning;
  stream.streamingBlocksArray = snapshot.streamingBlocks;
  stream.toolUsesArray = snapshot.toolUses;
  stream.toolResultsArray = snapshot.toolResults;
  stream.toolOutputAccumulated = snapshot.streamingToolOutput;
  stream.lastEventTime = Date.now();

  if (snapshot.phase === 'completed' || snapshot.phase === 'stopped' || snapshot.phase === 'error') {
    finishLocalStream(stream);
    return;
  }
}

function handleWebSocketUiEvent(params: StartStreamParams, event: Record<string, unknown>): void {
  const { type, data } = event;
  if (type === 'mode_changed' && typeof data === 'string') {
    params.onModeChanged?.(data);
    return;
  }
  if (type === 'task_update' && typeof data === 'string') {
    try {
      const parsed = JSON.parse(data) as { session_id?: string; todos?: unknown };
      window.dispatchEvent(new CustomEvent('tasks-updated', {
        detail: { sessionId: parsed.session_id, todos: parsed.todos },
      }));
    } catch {
      // Ignore malformed task updates.
    }
    return;
  }
  if (type === 'init_meta' && typeof data === 'string') {
    try {
      params.onInitMeta?.(JSON.parse(data));
    } catch {
      // Ignore malformed initialization metadata.
    }
    return;
  }
  if (type === 'status' && typeof data === 'string') {
    try {
      const parsed = JSON.parse(data) as {
        type?: string;
        skills?: string[];
        added?: string[];
        removed?: string[];
      };
      if (parsed.type === 'skills_updated') params.onSkillsUpdated?.(parsed);
    } catch {
      // Plain status text is represented by the authoritative snapshot.
    }
  }
}

function attachWebSocketStream(stream: ActiveStream, params?: StartStreamParams): void {
  websocketSubscriptions.get(stream.sessionId)?.();
  const unsubscribe = subscribeChatWebSocket(stream.sessionId, (message) => {
    if (message.type === 'snapshot' && message.snapshot) {
      applyWebSocketSnapshot(stream, message.snapshot, message.seq ?? 0);
    } else if (params && message.type === 'event' && message.event) {
      handleWebSocketUiEvent(params, message.event);
    }
  });
  websocketSubscriptions.set(stream.sessionId, unsubscribe);
}

function failToStart(stream: ActiveStream, error: unknown): void {
  const message = error instanceof Error ? error.message : 'Unknown error';
  const code = (error as { code?: string })?.code;
  const isSessionBusy = code === 'SESSION_BUSY';
  const errorCode = code === 'compact.noHistory'
    ? code
    : isSessionBusy
      ? 'streamError.sessionBusy'
      : 'streamError.general';
  stream.snapshot = {
    ...buildSnapshot(stream),
    phase: 'error',
    completedAt: Date.now(),
    error: message,
    errorCode,
    errorParams: isSessionBusy || code === 'compact.noHistory' ? null : { message },
    finalMessageContent: null,
    statusText: undefined,
  };
  setSessionSnapshot(stream.sessionId, 0, stream.snapshot);
  finishLocalStream(stream);
}

async function startBackendStream(stream: ActiveStream, params: StartStreamParams): Promise<boolean> {
  let effectiveContent = params.content;
  if (params.pendingImageNotices?.length) {
    effectiveContent = `${params.pendingImageNotices.join('\n\n')}\n\n---\n\n${params.content}`;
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
        ...(params.files?.length ? { files: params.files } : {}),
        ...(params.userPromptAppend ? { userPromptAppend: params.userPromptAppend } : {}),
        ...(params.autoTrigger ? { autoTrigger: true } : {}),
        ...(params.effort ? { effort: params.effort } : {}),
        ...(params.thinking ? { thinking: params.thinking } : {}),
        ...(params.displayOverride ? { displayOverride: params.displayOverride } : {}),
      }),
      signal: stream.abortController.signal,
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({ error: response.statusText }));
      const error = new Error(body.error || `Failed to send message (${response.status})`);
      if (body.code === 'SESSION_BUSY') Object.assign(error, { code: 'SESSION_BUSY' });
      throw error;
    }
    refreshChatWebSocketSubscription(stream.sessionId);
    return true;
  } catch (error) {
    if (stream.abortController.signal.aborted && stream.isUserStopped) return false;
    failToStart(stream, error);
    return false;
  }
}

export async function startRegisteredStream(
  sessionId: string,
  statusText: string,
  startBackend: (signal: AbortSignal) => Promise<Response>,
): Promise<boolean> {
  const existing = getStreamsMap().get(sessionId);
  if (existing?.snapshot.phase === 'active') {
    existing.isUserStopped = true;
    existing.abortController.abort();
    cleanupTimers(existing);
    websocketSubscriptions.get(sessionId)?.();
  }

  const stream = createLocalStream(sessionId, 'active', Date.now());
  stream.snapshot = { ...stream.snapshot, statusText };
  getStreamsMap().set(sessionId, stream);
  setSessionSnapshot(sessionId, 0, stream.snapshot);
  startPowerBlocker(sessionId);
  resetChatWebSocketSequence(sessionId, stream.snapshot.startedAt);
  if (typeof window !== 'undefined') attachWebSocketStream(stream);

  try {
    const response = await startBackend(stream.abortController.signal);
    if (!response.ok) {
      const body = await response.json().catch(() => ({ error: response.statusText }));
      const error = new Error(body.error || `Failed to start stream (${response.status})`);
      if (body.code) Object.assign(error, { code: body.code });
      throw error;
    }
    if (typeof window !== 'undefined') refreshChatWebSocketSubscription(sessionId);
    return true;
  } catch (error) {
    if (stream.abortController.signal.aborted && stream.isUserStopped) return false;
    failToStart(stream, error);
    return false;
  }
}

export function startStream(params: StartStreamParams): Promise<boolean> {
  const existing = getStreamsMap().get(params.sessionId);
  if (existing?.snapshot.phase === 'active') {
    existing.isUserStopped = true;
    existing.abortController.abort();
    cleanupTimers(existing);
    websocketSubscriptions.get(params.sessionId)?.();
  }

  const stream = createLocalStream(params.sessionId, 'active', Date.now(), params.sendMessageFn);
  getStreamsMap().set(params.sessionId, stream);
  setSessionSnapshot(params.sessionId, 0, stream.snapshot);
  startPowerBlocker(params.sessionId);
  resetChatWebSocketSequence(params.sessionId, stream.snapshot.startedAt);
  attachWebSocketStream(stream, params);
  return startBackendStream(stream, params);
}

export function resumeWebSocketStream(sessionId: string, startedAt?: number): boolean {
  if (getStreamsMap().has(sessionId)) return false;
  const stream = createLocalStream(sessionId, 'reconnecting', startedAt || Date.now());
  getStreamsMap().set(sessionId, stream);
  setSessionSnapshot(sessionId, 0, stream.snapshot);
  resetChatWebSocketSequence(sessionId, stream.snapshot.startedAt);
  attachWebSocketStream(stream);
  refreshChatWebSocketSubscription(sessionId);
  startPowerBlocker(sessionId);
  return true;
}

export async function stopStream(sessionId: string): Promise<void> {
  const stream = getStreamsMap().get(sessionId);
  if (stream) {
    stream.isUserStopped = true;
    stream.abortController.abort();
    const snapshot = createUserStoppedSnapshot(buildSnapshot(stream));
    stream.snapshot = snapshot;
    setSessionSnapshot(sessionId, getSessionSequence(sessionId), snapshot);
    finishLocalStream(stream);
  }
  try {
    await fetch('/api/chat/interrupt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    });
  } catch (error) {
    console.warn('[stream] interrupt request failed:', error);
  }
}

export function getSnapshot(sessionId: string): SessionStreamSnapshot | null {
  return getSessionSnapshot(sessionId);
}

export function isStreamActive(sessionId: string): boolean {
  return getSessionStreamSummaries().get(sessionId)?.active ?? false;
}

export function getActiveSessionIds(): string[] {
  return [...getSessionStreamSummaries().values()]
    .filter((summary) => summary.active)
    .map((summary) => summary.sessionId);
}

export async function respondToPermission(
  sessionId: string,
  decision: 'allow' | 'allow_session' | 'deny',
  updatedInput?: Record<string, unknown>,
  denyMessage?: string,
): Promise<void> {
  const stream = getStreamsMap().get(sessionId);
  if (!stream?.snapshot.pendingPermission) return;
  const permission = stream.snapshot.pendingPermission;
  const body = {
    permissionRequestId: permission.permissionRequestId,
    decision: decision === 'deny'
      ? { behavior: 'deny' as const, message: denyMessage }
      : {
        behavior: 'allow' as const,
        ...(decision === 'allow_session' && permission.suggestions
          ? { updatedPermissions: permission.suggestions }
          : {}),
        ...(updatedInput ? { updatedInput } : {}),
      },
  };

  stream.snapshot = {
    ...stream.snapshot,
    permissionResolved: decision === 'deny' ? 'deny' : 'allow',
  };
  setSessionSnapshot(sessionId, getSessionSequence(sessionId), stream.snapshot);
  try {
    await fetch('/api/chat/permission', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (error) {
    console.warn('[stream] permission response failed:', error);
  }

  const answeredId = permission.permissionRequestId;
  setTimeout(() => {
    if (stream.snapshot.pendingPermission?.permissionRequestId !== answeredId) return;
    stream.snapshot = { ...stream.snapshot, pendingPermission: null, permissionResolved: null };
    setSessionSnapshot(sessionId, getSessionSequence(sessionId), stream.snapshot);
  }, 1000);
}

export function clearSnapshot(sessionId: string): void {
  const stream = getStreamsMap().get(sessionId);
  if (!stream || stream.snapshot.phase === 'active') return;
  if (stream.gcTimer) clearTimeout(stream.gcTimer);
  stream.snapshot = {
    ...stream.snapshot,
    startedAt: 0,
    finalMessageContent: null,
    pendingQuestions: [],
  };
  removeSessionSnapshot(sessionId);
}
