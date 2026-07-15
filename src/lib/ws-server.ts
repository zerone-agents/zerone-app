import { WebSocketServer, WebSocket } from 'ws';
import { getStreamRegistry } from './stream-registry';
import type { SessionStreamSnapshot } from '@/types';

interface ClientState {
  ws: WebSocket;
  subscribedSessionId: string | null;
  pongReceived: boolean;
  pumpAbortController?: AbortController;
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
    subscribedSessionId: null,
    pongReceived: true,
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
  if (state?.pumpAbortController) {
    state.pumpAbortController.abort();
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

  state.subscribedSessionId = sessionId;
  const registry = getStreamRegistry();
  const sseStream = registry.subscribe(sessionId, {
    onCancel: () => {
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'unsubscribed', sessionId }));
      }
    },
  });

  if (!sseStream) return;

  const initialSnapshot = registry.getSnapshot(sessionId);
  if (initialSnapshot) {
    sendSnapshot(ws, sessionId, initialSnapshot);
  }

  const abortController = new AbortController();
  state.pumpAbortController = abortController;

  const reader = sseStream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let lastSnapshotTime = 0;
  const SNAPSHOT_THROTTLE_MS = 100;

  const pump = async () => {
    try {
      while (!abortController.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        if (ws.readyState !== 1) break;

        // The SSE stream carries raw agent events. We parse them only so
        // the registry updates its internal snapshot; we then forward the
        // latest snapshot to the WebSocket client on a throttled basis.
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const payload = line.slice(6);
          try {
            const event = JSON.parse(payload);
            if (event.type === 'snapshot') continue;
          } catch {
            // malformed JSON — ignore
          }
        }

        const now = Date.now();
        if (now - lastSnapshotTime >= SNAPSHOT_THROTTLE_MS) {
          lastSnapshotTime = now;
          const latestSnapshot = registry.getSnapshot(sessionId);
          if (latestSnapshot) {
            sendSnapshot(ws, sessionId, latestSnapshot);
          }
        }
      }
    } catch (err) {
      if (abortController.signal.aborted) return;
      console.error('[ws] pump error:', err instanceof Error ? err.message : err);
    } finally {
      try {
        reader.cancel().catch(() => {});
      } catch {
        // ignore
      }

      // Send final snapshot once the stream ends (completed/stopped/error).
      const finalSnapshot = registry.getSnapshot(sessionId);
      if (finalSnapshot && ws.readyState === 1) {
        sendSnapshot(ws, sessionId, finalSnapshot);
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
