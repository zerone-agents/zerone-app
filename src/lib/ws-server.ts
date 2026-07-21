import { WebSocket, WebSocketServer } from 'ws';
import { getStreamRegistry } from './stream-registry';
import type { RuntimeStreamEvent } from './stream-registry/types';
import type {
  CronExecution,
  CronRuntimeWebSocketEvent,
  CronTask,
  SessionStreamSnapshot,
} from '@/types';

interface ClientState {
  ws: WebSocket;
  pongReceived: boolean;
  subscriptions: Map<string, () => void>;
}

const HEARTBEAT_INTERVAL_MS = 5_000;
const SNAPSHOT_THROTTLE_MS = 100;
const UI_EVENT_TYPES = new Set(['mode_changed', 'task_update', 'init_meta', 'status']);
const clients = new Map<WebSocket, ClientState>();
let wss: WebSocketServer | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

function sessionSubscriptionKey(sessionId: string): string {
  return `session:${sessionId}`;
}

function topicSubscriptionKey(topic: 'cron'): string {
  return `topic:${topic}`;
}

function startHeartbeat(): void {
  if (heartbeatTimer) return;
  heartbeatTimer = setInterval(() => {
    let activeClients = 0;
    for (const [ws, state] of clients) {
      if (ws.readyState !== WebSocket.OPEN) {
        cleanupClient(ws);
        continue;
      }
      activeClients += 1;
      if (!state.pongReceived) {
        ws.terminate();
        cleanupClient(ws);
        continue;
      }
      state.pongReceived = false;
      ws.send(JSON.stringify({ type: 'ping' }));
    }
    if (activeClients === 0 && heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }, HEARTBEAT_INTERVAL_MS);
}

export function registerClient(ws: WebSocket): void {
  clients.set(ws, { ws, pongReceived: true, subscriptions: new Map() });
  startHeartbeat();
  ws.on('pong', () => {
    const state = clients.get(ws);
    if (state) state.pongReceived = true;
  });
  ws.on('close', () => cleanupClient(ws));
  ws.on('error', () => cleanupClient(ws));
}

export function cleanupClient(ws: WebSocket): void {
  const state = clients.get(ws);
  if (state) {
    for (const unsubscribe of state.subscriptions.values()) unsubscribe();
    state.subscriptions.clear();
  }
  clients.delete(ws);
}

function sendSnapshot(
  ws: WebSocket,
  sessionId: string,
  seq: number,
  snapshot: SessionStreamSnapshot,
): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type: 'snapshot', sessionId, seq, snapshot }));
}

function sendUiEvent(ws: WebSocket, sessionId: string, runtimeEvent: RuntimeStreamEvent): void {
  if (ws.readyState !== WebSocket.OPEN || !UI_EVENT_TYPES.has(runtimeEvent.event.type)) return;
  ws.send(JSON.stringify({
    type: 'event',
    sessionId,
    seq: runtimeEvent.seq,
    startedAt: runtimeEvent.startedAt,
    event: runtimeEvent.event,
  }));
}

function handleSubscribe(ws: WebSocket, sessionId: string, sinceSeq = 0): void {
  const state = clients.get(ws);
  if (!state) return;
  const subscriptionKey = sessionSubscriptionKey(sessionId);
  state.subscriptions.get(subscriptionKey)?.();
  state.subscriptions.delete(subscriptionKey);

  const registry = getStreamRegistry();
  const initialSnapshot = registry.getSnapshot(sessionId);
  if (!initialSnapshot) {
    console.warn('[stream-trace] ws server subscribe missing runtime', { sessionId, sinceSeq });
    return;
  }
  let snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSnapshotAt = 0;
  const flushSnapshot = () => {
    if (snapshotTimer) clearTimeout(snapshotTimer);
    snapshotTimer = null;
    lastSnapshotAt = Date.now();
    const snapshot = registry.getSnapshot(sessionId);
    if (snapshot) sendSnapshot(ws, sessionId, registry.getSequence(sessionId), snapshot);
  };
  const scheduleSnapshot = () => {
    const remaining = SNAPSHOT_THROTTLE_MS - (Date.now() - lastSnapshotAt);
    if (remaining <= 0) {
      flushSnapshot();
    } else if (!snapshotTimer) {
      snapshotTimer = setTimeout(flushSnapshot, remaining);
    }
  };

  const unsubscribeRuntime = registry.subscribeRuntime(sessionId, (runtimeEvent) => {
    sendUiEvent(ws, sessionId, runtimeEvent);
    const snapshot = registry.getSnapshot(sessionId);
    if (snapshot && ['completed', 'stopped', 'error'].includes(snapshot.phase)) {
      flushSnapshot();
    } else {
      scheduleSnapshot();
    }
  });
  if (!unsubscribeRuntime) return;

  const unsubscribe = () => {
    if (snapshotTimer) clearTimeout(snapshotTimer);
    unsubscribeRuntime();
  };
  state.subscriptions.set(subscriptionKey, unsubscribe);

  for (const runtimeEvent of registry.getEventsSince(sessionId, sinceSeq)) {
    sendUiEvent(ws, sessionId, runtimeEvent);
  }
  sendSnapshot(ws, sessionId, registry.getSequence(sessionId), initialSnapshot);
}

function broadcastCronEvent(event: CronRuntimeWebSocketEvent): void {
  const subscriptionKey = topicSubscriptionKey('cron');
  const serialized = JSON.stringify(event);
  for (const [ws, state] of clients) {
    if (ws.readyState === WebSocket.OPEN && state.subscriptions.has(subscriptionKey)) {
      ws.send(serialized);
    }
  }
}

export function broadcastCronTaskChanged(task: CronTask): void {
  broadcastCronEvent({ type: 'cron.task.changed', payload: task });
}

export function broadcastCronExecutionChanged(execution: CronExecution): void {
  broadcastCronEvent({ type: 'cron.execution.changed', payload: execution });
}

export function handleWebSocketMessage(
  ws: WebSocket,
  message: { type?: string; sessionId?: string; sinceSeq?: number; topic?: 'cron' },
): void {
  const state = clients.get(ws);
  if (!state) return;
  if (message.type === 'subscribe' && message.topic === 'cron') {
    state.subscriptions.set(topicSubscriptionKey(message.topic), () => undefined);
  } else if (message.type === 'unsubscribe' && message.topic === 'cron') {
    const subscriptionKey = topicSubscriptionKey(message.topic);
    state.subscriptions.get(subscriptionKey)?.();
    state.subscriptions.delete(subscriptionKey);
  } else if (message.type === 'subscribe' && message.sessionId) {
    handleSubscribe(ws, message.sessionId, message.sinceSeq ?? 0);
  } else if (message.type === 'unsubscribe' && message.sessionId) {
    const subscriptionKey = sessionSubscriptionKey(message.sessionId);
    state.subscriptions.get(subscriptionKey)?.();
    state.subscriptions.delete(subscriptionKey);
  } else if (message.type === 'pong') {
    state.pongReceived = true;
  }
}

export function getWebSocketServer(port: number): WebSocketServer {
  if (wss) return wss;
  wss = new WebSocketServer({ port, host: '127.0.0.1' });
  wss.on('connection', (ws) => {
    registerClient(ws);
    ws.on('message', (data) => {
      try {
        handleWebSocketMessage(ws, JSON.parse(data.toString()));
      } catch {
        // Ignore malformed messages.
      }
    });
  });
  return wss;
}

export function getWebSocketServerPort(): number | null {
  return wss ? (wss.address() as { port: number }).port : null;
}

export function getConnectedClients(): number {
  return clients.size;
}
