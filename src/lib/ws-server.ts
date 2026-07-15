import { WebSocketServer, WebSocket } from 'ws';
import { getStreamRegistry } from './stream-registry';
import type { SessionStreamSnapshot } from '@/types';

interface ClientState {
  ws: WebSocket;
  pongReceived: boolean;
  subscriptions: Map<string, AbortController>;
}

const clients = new Map<WebSocket, ClientState>();
let wss: WebSocketServer | null = null;

const HEARTBEAT_INTERVAL_MS = 5_000;

let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

function startHeartbeat(): void {
  if (heartbeatTimer) return;
  heartbeatTimer = setInterval(() => {
    let activeClients = 0;
    for (const [ws, state] of clients) {
      if (ws.readyState !== 1) {
        clients.delete(ws);
        continue;
      }
      activeClients += 1;
      if (!state.pongReceived) {
        ws.terminate();
        clients.delete(ws);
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
  const state: ClientState = {
    ws,
    pongReceived: true,
    subscriptions: new Map(),
  };
  clients.set(ws, state);
  startHeartbeat();

  ws.on('pong', () => {
    const s = clients.get(ws);
    if (s) s.pongReceived = true;
  });

  ws.on('close', () => cleanupClient(ws));
  ws.on('error', () => cleanupClient(ws));
}

export function cleanupClient(ws: WebSocket): void {
  const state = clients.get(ws);
  if (state) {
    for (const controller of state.subscriptions.values()) controller.abort();
    state.subscriptions.clear();
  }
  clients.delete(ws);
}

function sendSnapshot(ws: WebSocket, sessionId: string, snapshot: SessionStreamSnapshot): void {
  if (ws.readyState !== 1) return;
  ws.send(JSON.stringify({ type: 'snapshot', sessionId, snapshot }));
}

function handleSubscribe(ws: WebSocket, sessionId: string): void {
  const state = clients.get(ws);
  if (!state) return;

  state.subscriptions.get(sessionId)?.abort();
  state.subscriptions.delete(sessionId);
  const registry = getStreamRegistry();
  const eventStream = registry.subscribe(sessionId, {
    onCancel: () => {
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'unsubscribed', sessionId }));
      }
    },
  });

  if (!eventStream) return;

  const initialSnapshot = registry.getSnapshot(sessionId);
  if (initialSnapshot) {
    sendSnapshot(ws, sessionId, initialSnapshot);
  }

  const abortController = new AbortController();
  state.subscriptions.set(sessionId, abortController);

  const reader = eventStream.getReader();
  abortController.signal.addEventListener('abort', () => {
    reader.cancel().catch(() => {});
  }, { once: true });
  const decoder = new TextDecoder();
  let buffer = '';
  let lastSnapshotTime = 0;
  let snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  const SNAPSHOT_THROTTLE_MS = 100;

  const sendLatestSnapshot = () => {
    snapshotTimer = null;
    lastSnapshotTime = Date.now();
    const latestSnapshot = registry.getSnapshot(sessionId);
    if (latestSnapshot) sendSnapshot(ws, sessionId, latestSnapshot);
  };

  const scheduleLatestSnapshot = () => {
    const remaining = SNAPSHOT_THROTTLE_MS - (Date.now() - lastSnapshotTime);
    if (remaining <= 0) {
      if (snapshotTimer) clearTimeout(snapshotTimer);
      sendLatestSnapshot();
      snapshotTimer = setTimeout(sendLatestSnapshot, SNAPSHOT_THROTTLE_MS);
    } else if (!snapshotTimer) {
      snapshotTimer = setTimeout(sendLatestSnapshot, remaining);
    }
  };

  const pump = async () => {
    try {
      while (!abortController.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        if (ws.readyState !== 1) break;

        // The registry stream carries raw agent events. We parse them only so
        // the registry updates its internal snapshot; we then forward the
        // latest snapshot to the WebSocket client on a throttled basis.
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const payload = line.slice(6);
          try {
            const event = JSON.parse(payload) as { type?: string };
            if (event.type === 'snapshot') continue;
            if (
              event.type === 'mode_changed'
              || event.type === 'task_update'
              || event.type === 'init_meta'
              || event.type === 'status'
            ) {
              ws.send(JSON.stringify({ type: 'event', sessionId, event }));
            }
          } catch {
            // malformed JSON — ignore
          }
        }

        scheduleLatestSnapshot();
      }
    } catch (err) {
      if (abortController.signal.aborted) return;
      console.error('[ws] pump error:', err instanceof Error ? err.message : err);
    } finally {
      if (snapshotTimer) clearTimeout(snapshotTimer);
      try {
        reader.cancel().catch(() => {});
      } catch {
        // ignore
      }

      // Send final snapshot once the stream ends (completed/stopped/error).
      const finalSnapshot = registry.getSnapshot(sessionId);
      if (!abortController.signal.aborted && finalSnapshot && ws.readyState === 1) {
        sendSnapshot(ws, sessionId, finalSnapshot);
      }
      if (state.subscriptions.get(sessionId) === abortController) {
        state.subscriptions.delete(sessionId);
      }
    }
  };

  pump().catch(() => {});
}

export function handleWebSocketMessage(
  ws: WebSocket,
  message: { type?: string; sessionId?: string },
): void {
  const state = clients.get(ws);
  if (!state) return;

  if (message.type === 'subscribe' && message.sessionId) {
    handleSubscribe(ws, message.sessionId);
  }

  if (message.type === 'unsubscribe' && message.sessionId) {
    state.subscriptions.get(message.sessionId)?.abort();
    state.subscriptions.delete(message.sessionId);
  }

  if (message.type === 'pong') {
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
        const message = JSON.parse(data.toString()) as { type?: string; sessionId?: string };
        handleWebSocketMessage(ws, message);
      } catch {
        // ignore malformed messages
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
