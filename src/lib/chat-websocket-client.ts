import type { ChatWebSocketMessage } from '@/types';

type MessageHandler = (message: ChatWebSocketMessage) => void;

const PING_TIMEOUT_MS = 15_000;
const RECONNECT_DELAYS = [0, 100, 500, 1000, 2000, 4000, 8000, 16000, 30000];

const handlers = new Map<string, Set<MessageHandler>>();
const latestSequences = new Map<string, number>();
const connectionListeners = new Set<() => void>();
let socket: WebSocket | null = null;
let connecting = false;
let connected = false;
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

function setConnected(value: boolean): void {
  if (connected === value) return;
  connected = value;
  notifyConnectionListeners();
}

function resetPingTimeout(): void {
  if (pingTimer) clearTimeout(pingTimer);
  pingTimer = setTimeout(() => socket?.close(), PING_TIMEOUT_MS);
}

function scheduleReconnect(): void {
  if (reconnectTimer || handlers.size === 0) return;
  const delay = RECONNECT_DELAYS[Math.min(reconnectAttempt, RECONNECT_DELAYS.length - 1)];
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connect();
  }, delay);
}

async function connect(): Promise<void> {
  if (socket || connecting || handlers.size === 0) return;
  connecting = true;
  try {
    const port = await getWebSocketPort();
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    socket = ws;

    ws.onopen = () => {
      reconnectAttempt = 0;
      setConnected(true);
      resetPingTimeout();
      for (const sessionId of handlers.keys()) {
        ws.send(JSON.stringify({
          type: 'subscribe',
          sessionId,
          sinceSeq: latestSequences.get(sessionId) ?? 0,
        }));
      }
    };

    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data) as ChatWebSocketMessage;
        if (message.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong' }));
          resetPingTimeout();
          return;
        }
        if (message.type === 'pong') {
          resetPingTimeout();
          return;
        }
        if (!message.sessionId) return;
        if (typeof message.seq === 'number') {
          const currentSeq = latestSequences.get(message.sessionId) ?? 0;
          if (message.seq < currentSeq) return;
          latestSequences.set(message.sessionId, message.seq);
        }
        for (const handler of handlers.get(message.sessionId) ?? []) handler(message);
      } catch {
        // Ignore malformed server messages.
      }
    };

    ws.onclose = () => {
      if (socket !== ws) return;
      socket = null;
      setConnected(false);
      if (pingTimer) clearTimeout(pingTimer);
      pingTimer = null;
      scheduleReconnect();
    };
    ws.onerror = () => ws.close();
  } catch {
    socket = null;
    setConnected(false);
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
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'unsubscribe', sessionId }));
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

export function resetChatWebSocketSequence(sessionId: string): void {
  latestSequences.delete(sessionId);
}

export function getChatWebSocketConnected(): boolean {
  return connected;
}

export function subscribeChatWebSocketConnection(listener: () => void): () => void {
  connectionListeners.add(listener);
  return () => connectionListeners.delete(listener);
}
