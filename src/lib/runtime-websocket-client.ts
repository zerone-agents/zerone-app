import type {
  FilesystemRuntimeWebSocketEvent,
  FilesystemSubscriptionParams,
  CronRuntimeWebSocketEvent,
  RuntimeWebSocketMessage,
  SessionStreamSnapshot,
} from '@/types';
import { getLiveConnectionState, hasLiveSubscriptions, subscribeLiveConnection } from './live-stream/browser-runtime';

type MessageHandler = (message: RuntimeWebSocketMessage) => void;
type CronMessageHandler = (event: CronRuntimeWebSocketEvent) => void;
type FilesystemMessageHandler = (event: FilesystemRuntimeWebSocketEvent) => void;

export type RuntimeWebSocketConnectionState = 'connecting' | 'connected' | 'reconnecting';

const PING_TIMEOUT_MS = 15_000;
const RECONNECT_DELAYS = [0, 100, 500, 1000, 2000, 4000, 8000, 16000, 30000];

const handlers = new Map<string, Set<MessageHandler>>();
const cronHandlers = new Set<CronMessageHandler>();
const filesystemSubscriptions = new Map<string, {
  params: FilesystemSubscriptionParams;
  handler: FilesystemMessageHandler;
}>();
const latestSequences = new Map<string, number>();
const minimumStartedAts = new Map<string, number>();
const connectionListeners = new Set<() => void>();
const runtimeOpenListeners = new Set<() => void>();
let socket: WebSocket | null = null;
let connecting = false;
let connectionState: RuntimeWebSocketConnectionState = 'connecting';
let hasConnectedSnapshot = false;
let reconnectAttempt = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let pingTimer: ReturnType<typeof setTimeout> | null = null;

async function getWebSocketPort(): Promise<number> {
  if (window.electronAPI?.env?.getWebSocketPort) {
    return window.electronAPI.env.getWebSocketPort();
  }
  return parseInt(window.location.port || '3000', 10) + 1;
}

function notifyConnectionListeners(): void {
  for (const listener of connectionListeners) listener();
}

function notifyRuntimeOpenListeners(): void {
  for (const listener of runtimeOpenListeners) listener();
}

function setConnectionState(value: RuntimeWebSocketConnectionState): void {
  if (connectionState === value) return;
  connectionState = value;
  notifyConnectionListeners();
}

function isValidSnapshot(value: unknown, sessionId: string): value is SessionStreamSnapshot {
  if (!value || typeof value !== 'object') return false;
  const snapshot = value as Partial<SessionStreamSnapshot>;
  return snapshot.sessionId === sessionId
    && typeof snapshot.phase === 'string'
    && typeof snapshot.streamingContent === 'string'
    && typeof snapshot.streamingReasoning === 'string'
    && Array.isArray(snapshot.streamingBlocks)
    && typeof snapshot.startedAt === 'number';
}

function resetPingTimeout(): void {
  if (pingTimer) clearTimeout(pingTimer);
  pingTimer = setTimeout(() => socket?.close(), PING_TIMEOUT_MS);
}

function hasSubscriptions(): boolean {
  return handlers.size > 0 || cronHandlers.size > 0 || filesystemSubscriptions.size > 0;
}

function resetChatConnectionStateIfIdle(): void {
  if (handlers.size > 0) return;
  hasConnectedSnapshot = false;
  setConnectionState('connecting');
}

function cancelReconnectIfUnsubscribed(): void {
  if (hasSubscriptions()) return;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
}

function scheduleReconnect(): void {
  if (reconnectTimer || !hasSubscriptions()) return;
  const delay = RECONNECT_DELAYS[Math.min(reconnectAttempt, RECONNECT_DELAYS.length - 1)];
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connect();
  }, delay);
}

async function connect(): Promise<void> {
  if (socket || connecting || !hasSubscriptions()) return;
  if (hasConnectedSnapshot) setConnectionState('reconnecting');
  connecting = true;
  try {
    const port = await getWebSocketPort();
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    socket = ws;

    ws.onopen = () => {
      reconnectAttempt = 0;
      resetPingTimeout();
      for (const sessionId of handlers.keys()) {
        ws.send(JSON.stringify({
          type: 'subscribe',
          sessionId,
          sinceSeq: latestSequences.get(sessionId) ?? 0,
        }));
      }
      if (cronHandlers.size > 0) {
        ws.send(JSON.stringify({ type: 'subscribe', topic: 'cron' }));
      }
      for (const [subscriptionId, subscription] of filesystemSubscriptions) {
        ws.send(JSON.stringify({
          type: 'resource.subscribe',
          subscriptionId,
          resource: 'filesystem',
          params: subscription.params,
        }));
      }
      notifyRuntimeOpenListeners();
    };

    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data) as RuntimeWebSocketMessage
          | CronRuntimeWebSocketEvent
          | FilesystemRuntimeWebSocketEvent;
        if ('subscriptionId' in message && message.subscriptionId) {
          filesystemSubscriptions.get(message.subscriptionId)?.handler(message);
          return;
        }
        if (message.type === 'cron.task.changed' || message.type === 'cron.execution.changed') {
          for (const handler of cronHandlers) handler(message);
          return;
        }
        if (message.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong' }));
          resetPingTimeout();
          return;
        }
        if (message.type === 'pong') {
          resetPingTimeout();
          return;
        }
        const runtimeMessage = message as RuntimeWebSocketMessage;
        if (!runtimeMessage.sessionId) return;
        if (runtimeMessage.type === 'snapshot'
          && (!handlers.has(runtimeMessage.sessionId)
            || !isValidSnapshot(runtimeMessage.snapshot, runtimeMessage.sessionId))) return;
        const messageStartedAt = runtimeMessage.type === 'snapshot'
          ? runtimeMessage.snapshot?.startedAt
          : runtimeMessage.startedAt;
        const minimumStartedAt = minimumStartedAts.get(runtimeMessage.sessionId);
        if (typeof messageStartedAt === 'number'
          && typeof minimumStartedAt === 'number'
          && messageStartedAt < minimumStartedAt) {
          console.warn('[stream-trace] ws drop older generation', {
            sessionId: runtimeMessage.sessionId,
            type: runtimeMessage.type,
            seq: runtimeMessage.seq ?? 0,
            incomingStartedAt: messageStartedAt,
            minimumStartedAt,
          });
          return;
        }
        if (typeof runtimeMessage.seq === 'number') {
          const currentSeq = latestSequences.get(runtimeMessage.sessionId) ?? 0;
          if (runtimeMessage.seq < currentSeq) {
            console.warn('[stream-trace] ws drop stale message', {
              sessionId: runtimeMessage.sessionId,
              type: runtimeMessage.type,
              seq: runtimeMessage.seq,
              currentSeq,
            });
            return;
          }
          latestSequences.set(runtimeMessage.sessionId, runtimeMessage.seq);
        }
        if (runtimeMessage.type === 'snapshot' && runtimeMessage.snapshot) {
          hasConnectedSnapshot = true;
          setConnectionState('connected');
        }
        for (const handler of handlers.get(runtimeMessage.sessionId) ?? []) handler(runtimeMessage);
      } catch {
        // Ignore malformed server messages.
      }
    };

    ws.onclose = (event) => {
      if (socket !== ws) return;
      console.warn('[stream-trace] ws close', { code: event.code, reason: event.reason });
      socket = null;
      setConnectionState(hasConnectedSnapshot ? 'reconnecting' : 'connecting');
      if (pingTimer) clearTimeout(pingTimer);
      pingTimer = null;
      scheduleReconnect();
    };
    ws.onerror = () => {
      console.warn('[stream-trace] ws error');
      ws.close();
    };
  } catch (error) {
    console.warn('[stream-trace] ws connect failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    socket = null;
    setConnectionState(hasConnectedSnapshot ? 'reconnecting' : 'connecting');
    scheduleReconnect();
  } finally {
    connecting = false;
  }
}

export function subscribeChatWebSocket(sessionId: string, handler: MessageHandler): () => void {
  let sessionHandlers = handlers.get(sessionId);
  const isFirst = !sessionHandlers;
  if (!sessionHandlers) {
    sessionHandlers = new Set();
    handlers.set(sessionId, sessionHandlers);
  }
  sessionHandlers.add(handler);

  if (isFirst && socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({
      type: 'subscribe',
      sessionId,
      sinceSeq: latestSequences.get(sessionId) ?? 0,
    }));
  } else {
    void connect();
  }

  return () => {
    const current = handlers.get(sessionId);
    current?.delete(handler);
    if (current && current.size > 0) return;
    handlers.delete(sessionId);
    resetChatConnectionStateIfIdle();
    cancelReconnectIfUnsubscribed();
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'unsubscribe', sessionId }));
    }
  };
}

export function subscribeCronRuntime(handler: CronMessageHandler): () => void {
  const isFirst = cronHandlers.size === 0;
  cronHandlers.add(handler);

  if (isFirst && socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'subscribe', topic: 'cron' }));
  } else {
    void connect();
  }

  return () => {
    cronHandlers.delete(handler);
    if (cronHandlers.size > 0) return;
    resetChatConnectionStateIfIdle();
    cancelReconnectIfUnsubscribed();
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'unsubscribe', topic: 'cron' }));
    }
  };
}

export function subscribeFilesystemRuntime(
  subscriptionId: string,
  params: FilesystemSubscriptionParams,
  handler: FilesystemMessageHandler,
): () => void {
  filesystemSubscriptions.set(subscriptionId, { params, handler });
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({
      type: 'resource.subscribe',
      subscriptionId,
      resource: 'filesystem',
      params,
    }));
  } else {
    void connect();
  }

  return () => {
    const current = filesystemSubscriptions.get(subscriptionId);
    if (current?.handler !== handler) return;
    filesystemSubscriptions.delete(subscriptionId);
    resetChatConnectionStateIfIdle();
    cancelReconnectIfUnsubscribed();
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'resource.unsubscribe', subscriptionId }));
    }
  };
}

export function refreshChatWebSocketSubscription(sessionId: string): void {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({
      type: 'subscribe',
      sessionId,
      sinceSeq: latestSequences.get(sessionId) ?? 0,
    }));
  } else {
    void connect();
  }
}

export function resetChatWebSocketSequence(sessionId: string, minimumStartedAt?: number): void {
  latestSequences.delete(sessionId);
  if (typeof minimumStartedAt === 'number') {
    minimumStartedAts.set(sessionId, minimumStartedAt);
  } else {
    minimumStartedAts.delete(sessionId);
  }
}

export function getRuntimeWebSocketConnected(): boolean {
  return getRuntimeWebSocketConnectionState() === 'connected';
}

export function getRuntimeWebSocketConnectionState(): RuntimeWebSocketConnectionState {
  return hasLiveSubscriptions() ? getLiveConnectionState() : connectionState;
}

export function subscribeRuntimeWebSocketConnection(listener: () => void): () => void {
  connectionListeners.add(listener);
  const unsubscribe = subscribeLiveConnection(listener);
  return () => { connectionListeners.delete(listener); unsubscribe(); };
}

/** Invoked after the shared runtime WebSocket successfully opens or reconnects. */
export function subscribeRuntimeWebSocketOpen(listener: () => void): () => void {
  runtimeOpenListeners.add(listener);
  return () => runtimeOpenListeners.delete(listener);
}
