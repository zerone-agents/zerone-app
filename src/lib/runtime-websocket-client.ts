import type {
  FilesystemRuntimeWebSocketEvent,
  FilesystemSubscriptionParams,
  CronRuntimeWebSocketEvent,
} from '@/types';
import { getLiveConnectionState, hasLiveSubscriptions, subscribeLiveConnection } from './live-stream/browser-runtime';

type CronMessageHandler = (event: CronRuntimeWebSocketEvent) => void;
type FilesystemMessageHandler = (event: FilesystemRuntimeWebSocketEvent) => void;

export type RuntimeWebSocketConnectionState = 'connecting' | 'connected' | 'reconnecting';

const PING_TIMEOUT_MS = 15_000;
const RECONNECT_DELAYS = [0, 100, 500, 1000, 2000, 4000, 8000, 16000, 30000];

const cronHandlers = new Set<CronMessageHandler>();
const filesystemSubscriptions = new Map<string, {
  params: FilesystemSubscriptionParams;
  handler: FilesystemMessageHandler;
}>();
const connectionListeners = new Set<() => void>();
const runtimeOpenListeners = new Set<() => void>();
let socket: WebSocket | null = null;
let connecting = false;
let connectionState: RuntimeWebSocketConnectionState = 'connecting';
let hasConnected = false;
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

function resetPingTimeout(): void {
  if (pingTimer) clearTimeout(pingTimer);
  pingTimer = setTimeout(() => socket?.close(), PING_TIMEOUT_MS);
}

function hasSubscriptions(): boolean {
  return cronHandlers.size > 0 || filesystemSubscriptions.size > 0;
}

function cancelReconnectIfUnsubscribed(): void {
  if (hasSubscriptions()) return;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  if (pingTimer) clearTimeout(pingTimer);
  pingTimer = null;
  const idleSocket = socket;
  socket = null;
  idleSocket?.close();
  hasConnected = false;
  setConnectionState('connecting');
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
  if (hasConnected) setConnectionState('reconnecting');
  connecting = true;
  try {
    const port = await getWebSocketPort();
    if (!hasSubscriptions()) return;
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    socket = ws;

    ws.onopen = () => {
      if (socket !== ws) return;
      hasConnected = true;
      setConnectionState('connected');
      reconnectAttempt = 0;
      resetPingTimeout();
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
      if (socket !== ws) return;
      try {
        const message = JSON.parse(event.data) as { type: 'ping' | 'pong' }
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
      } catch {
        // Ignore malformed server messages.
      }
    };

    ws.onclose = (event) => {
      if (socket !== ws) return;
      console.warn('[stream-trace] ws close', { code: event.code, reason: event.reason });
      socket = null;
      setConnectionState(hasConnected ? 'reconnecting' : 'connecting');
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
    setConnectionState(hasConnected ? 'reconnecting' : 'connecting');
    scheduleReconnect();
  } finally {
    connecting = false;
  }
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
    cancelReconnectIfUnsubscribed();
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'resource.unsubscribe', subscriptionId }));
    }
  };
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
