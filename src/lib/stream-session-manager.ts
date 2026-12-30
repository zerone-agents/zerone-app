import type { SessionStreamSnapshot } from '@/types';
import { notifySessionListChanged } from './session-list-events';
import type { ActiveStream, StartStreamParams } from './stream-session-manager/stream-blocks';
import {
  buildSnapshot,
  cleanupTimers,
  getStreamsMap,
  scheduleGC,
} from './stream-session-manager/stream-blocks';
import { assembleFinalContent } from './stream-session-manager/final-content';
import {
  refreshLiveSession,
  resetLiveSession,
  subscribeLiveSession,
} from './live-stream/browser-runtime';
import {
  discardSessionStream,
  getSessionSnapshot,
  getSessionSequence,
  getSessionStreamSummaries,
  removeSessionSnapshot,
  setSessionSnapshot,
  getSessionGenerationId,
  isLiveSessionSnapshot,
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
  if (getSessionGenerationId(sessionId)) return false;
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

  stream.snapshot = snapshot;
  stream.accumulatedText = snapshot.streamingContent;
  stream.accumulatedReasoning = snapshot.streamingReasoning;
  stream.streamingBlocksArray = snapshot.streamingBlocks;
  stream.toolUsesArray = snapshot.toolUses;
  stream.toolResultsArray = snapshot.toolResults;
  stream.toolOutputAccumulated = snapshot.streamingToolOutput;
  stream.lastEventTime = Date.now();

  if (snapshot.phase === 'completed' || snapshot.phase === 'stopped' || snapshot.phase === 'error') {
    stopPowerBlocker(stream.sessionId);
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
  const unsubscribe = subscribeLiveSession(stream.sessionId, (message) => {
    if (message.type === 'view') {
      applyWebSocketSnapshot(stream, message.snapshot, message.seq ?? 0);
    } else if (params && message.type === 'event' && message.event) {
      handleWebSocketUiEvent(params, message.event);
    } else if (message.type === 'terminal') {
      stopPowerBlocker(stream.sessionId);
    } else if (message.type === 'reconciled' && getSessionGenerationId(stream.sessionId) === message.generationId) {
      stream.snapshot = { ...stream.snapshot, phase: getSessionStreamSummaries().get(stream.sessionId)?.phase ?? 'completed' };
      finishLocalStream(stream);
    }
  });
  websocketSubscriptions.set(stream.sessionId, unsubscribe);
}

const START_ERROR_I18N_KEYS: Record<string, string> = {
  SKILL_CHANGED: 'agents.skills.reselect',
  SESSION_BUSY: 'streamError.sessionBusy',
  BOUND_AGENT_CONFIG_CHANGED: 'streamError.boundAgentConfigChanged',
  BOUND_PROVIDER_CONFIG_CHANGED: 'streamError.boundProviderConfigChanged',
  CHAT_STOPPED_BEFORE_START: 'streamError.chatStoppedBeforeStart',
  STEER_WITHDRAWN: 'streamError.steerWithdrawn',
  ATTACHMENT_STORAGE_FAILED: 'streamError.attachmentStorageFailed',
  'compact.noHistory': 'compact.noHistory',
};

function failToStart(stream: ActiveStream, error: unknown): void {
  const message = error instanceof Error ? error.message : 'Unknown error';
  const code = (error as { code?: string })?.code;
  const mapped = code === 'ATTACHMENT_STORAGE_FAILED' && stream.queueItemId
    ? 'streamError.attachmentStorageFailedQueued'
    : code ? START_ERROR_I18N_KEYS[code] : undefined;
  const errorCode = mapped ?? 'streamError.general';
  stream.snapshot = {
    ...buildSnapshot(stream),
    phase: 'error',
    completedAt: Date.now(),
    // Mapped codes render locale-specific copy; keep raw filesystem details
    // out of the persisted error payload.
    error: code === 'ATTACHMENT_STORAGE_FAILED' ? null : message,
    errorCode,
    errorParams: mapped ? null : { message },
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
        clientMessageId: params.clientMessageId,
        ...(params.queueItemId ? { queueItemId: params.queueItemId } : {}),
        content: effectiveContent,
        mode: params.mode,
        model: params.model,
        provider_id: params.providerId,
        ...(params.files?.length ? { files: params.files } : {}),
        skillName: params.skillName, skillSourceId: params.skillSourceId,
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
      if (body.code) Object.assign(error, { code: body.code });
      throw error;
    }
    refreshLiveSession();
    notifySessionListChanged();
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
  resetLiveSession(sessionId, stream.snapshot.startedAt);
  if (typeof window !== 'undefined') attachWebSocketStream(stream);

  try {
    const response = await startBackend(stream.abortController.signal);
    if (!response.ok) {
      const body = await response.json().catch(() => ({ error: response.statusText }));
      const error = new Error(body.error || `Failed to start stream (${response.status})`);
      if (body.code) Object.assign(error, { code: body.code });
      throw error;
    }
    if (typeof window !== 'undefined') refreshLiveSession();
    notifySessionListChanged();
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
  stream.queueItemId = params.queueItemId;
  getStreamsMap().set(params.sessionId, stream);
  setSessionSnapshot(params.sessionId, 0, stream.snapshot);
  startPowerBlocker(params.sessionId);
  resetLiveSession(params.sessionId, stream.snapshot.startedAt);
  attachWebSocketStream(stream, params);
  return startBackendStream(stream, params);
}

/**
 * Abort only the local HTTP/stream connection for a queued item without
 * interrupting any other running generation in the session.
 */
export function isQueuedStreamActive(sessionId: string, queueItemId: string): boolean {
  const stream = getStreamsMap().get(sessionId);
  return !!stream && stream.queueItemId === queueItemId;
}

export function cancelQueuedStream(sessionId: string, queueItemId: string): boolean {
  const stream = getStreamsMap().get(sessionId);
  if (!stream || stream.queueItemId !== queueItemId) return false;
  stream.isUserStopped = true;
  stream.abortController.abort(new Error('Queued item withdrawn'));
  cleanupTimers(stream);
  stopPowerBlocker(sessionId);
  websocketSubscriptions.get(sessionId)?.();
  websocketSubscriptions.delete(sessionId);
  if (getStreamsMap().get(sessionId) === stream) getStreamsMap().delete(sessionId);
  discardSessionStream(sessionId);
  return true;
}

export function resumeWebSocketStream(sessionId: string, startedAt?: number): boolean {
  const existing = getStreamsMap().get(sessionId);
  if (existing && (startedAt === undefined || existing.snapshot.startedAt === startedAt)
    && (existing.snapshot.phase === 'active' || existing.snapshot.phase === 'reconnecting')) return false;
  if (existing) { cleanupTimers(existing); websocketSubscriptions.get(sessionId)?.(); }
  const stream = createLocalStream(sessionId, 'reconnecting', startedAt || Date.now());
  getStreamsMap().set(sessionId, stream);
  setSessionSnapshot(sessionId, 0, stream.snapshot);
  resetLiveSession(sessionId, stream.snapshot.startedAt);
  attachWebSocketStream(stream);
  refreshLiveSession();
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
    setSessionSnapshot(sessionId, getSessionSequence(sessionId), snapshot, !isLiveSessionSnapshot(sessionId, snapshot));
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
  const snapshot = getSessionSnapshot(sessionId) ?? stream?.snapshot;
  if (!snapshot?.pendingPermission) return;
  const permission = snapshot.pendingPermission;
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

  const updated: SessionStreamSnapshot = {
    ...snapshot,
    permissionResolved: decision === 'deny' ? 'deny' : 'allow',
  };
  if (stream) stream.snapshot = updated;
  setSessionSnapshot(sessionId, getSessionSequence(sessionId), updated, !isLiveSessionSnapshot(sessionId, updated));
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
    const current = getSessionSnapshot(sessionId);
    if (current?.pendingPermission?.permissionRequestId !== answeredId) return;
    const resolved = { ...current, pendingPermission: null, permissionResolved: null };
    if (stream) stream.snapshot = resolved;
    setSessionSnapshot(sessionId, getSessionSequence(sessionId), resolved, !isLiveSessionSnapshot(sessionId, resolved));
  }, 1000);
}

/** A delayed rollback response must not tear down a newer send. */
export function clearStreamAfterRollback(sessionId: string): boolean {
  const stream = getStreamsMap().get(sessionId);
  if (isStreamActive(sessionId) || stream?.snapshot.phase === 'active' || stream?.snapshot.phase === 'reconnecting') return false;
  resetLiveSession(sessionId);
  if (stream) {
    cleanupTimers(stream);
    getStreamsMap().delete(sessionId);
    websocketSubscriptions.get(sessionId)?.();
    websocketSubscriptions.delete(sessionId);
  }
  discardSessionStream(sessionId);
  return true;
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
