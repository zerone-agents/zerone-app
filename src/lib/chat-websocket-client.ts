import type { ChatWebSocketMessage, SessionStreamSnapshot } from '@/types';

type MessageHandler = (message: ChatWebSocketMessage) => void;

export type ChatWebSocketConnectionState = 'connecting' | 'connected' | 'reconnecting';

const PING_TIMEOUT_MS = 15_000;
const RECONNECT_DELAYS = [0, 100, 500, 1000, 2000, 4000, 8000, 16000, 30000];

const handlers = new Map<string, Set<MessageHandler>>();
const latestSequences = new Map<string, number>();
const minimumStartedAts = new Map<string, number>();
const connectionListeners = new Set<() => void>();
const traceStates = new Map<string, { startedAt: number; phase: string; hasOutput: boolean }>();
let socket: WebSocket | null = null;
let connecting = false;
let connectionState: ChatWebSocketConnectionState = 'connecting';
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

function setConnectionState(value: ChatWebSocketConnectionState): void {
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
  if (hasConnectedSnapshot) setConnectionState('reconnecting');
  connecting = true;
  try {
    const port = await getWebSocketPort();
    console.log('[stream-trace] ws connect', { port, sessions: [...handlers.keys()] });
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    socket = ws;

    ws.onopen = () => {
      console.log('[stream-trace] ws open', { sessions: [...handlers.keys()] });
      reconnectAttempt = 0;
      resetPingTimeout();
      for (const sessionId of handlers.keys()) {
        console.log('[stream-trace] ws subscribe', {
          sessionId,
          sinceSeq: latestSequences.get(sessionId) ?? 0,
          source: 'open',
        });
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
        if (message.type === 'snapshot'
          && (!handlers.has(message.sessionId)
            || !isValidSnapshot(message.snapshot, message.sessionId))) return;
        const messageStartedAt = message.type === 'snapshot'
          ? message.snapshot?.startedAt
          : message.startedAt;
        const minimumStartedAt = minimumStartedAts.get(message.sessionId);
        if (typeof messageStartedAt === 'number'
          && typeof minimumStartedAt === 'number'
          && messageStartedAt < minimumStartedAt) {
          console.warn('[stream-trace] ws drop older generation', {
            sessionId: message.sessionId,
            type: message.type,
            seq: message.seq ?? 0,
            incomingStartedAt: messageStartedAt,
            minimumStartedAt,
          });
          return;
        }
        if (typeof message.seq === 'number') {
          const currentSeq = latestSequences.get(message.sessionId) ?? 0;
          if (message.seq < currentSeq) {
            console.warn('[stream-trace] ws drop stale message', {
              sessionId: message.sessionId,
              type: message.type,
              seq: message.seq,
              currentSeq,
            });
            return;
          }
          latestSequences.set(message.sessionId, message.seq);
        }
        if (message.type === 'snapshot' && message.snapshot) {
          hasConnectedSnapshot = true;
          setConnectionState('connected');
          const snapshot = message.snapshot;
          const hasOutput = snapshot.streamingBlocks.length > 0
            || snapshot.streamingContent.length > 0
            || snapshot.streamingReasoning.length > 0;
          const previous = traceStates.get(message.sessionId);
          if (!previous
            || previous.startedAt !== snapshot.startedAt
            || previous.phase !== snapshot.phase
            || (!previous.hasOutput && hasOutput)) {
            console.log('[stream-trace] ws snapshot received', {
              sessionId: message.sessionId,
              seq: message.seq ?? 0,
              phase: snapshot.phase,
              startedAt: snapshot.startedAt,
              blocks: snapshot.streamingBlocks.length,
              contentLength: snapshot.streamingContent.length,
              reasoningLength: snapshot.streamingReasoning.length,
            });
            traceStates.set(message.sessionId, {
              startedAt: snapshot.startedAt,
              phase: snapshot.phase,
              hasOutput,
            });
          }
        }
        for (const handler of handlers.get(message.sessionId) ?? []) handler(message);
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
    console.log('[stream-trace] ws subscribe', {
      sessionId,
      sinceSeq: latestSequences.get(sessionId) ?? 0,
      source: 'attach',
    });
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
    traceStates.delete(sessionId);
    if (handlers.size === 0) {
      hasConnectedSnapshot = false;
      setConnectionState('connecting');
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (socket?.readyState === WebSocket.OPEN) {
      console.log('[stream-trace] ws unsubscribe', { sessionId });
      socket.send(JSON.stringify({ type: 'unsubscribe', sessionId }));
    }
  };
}

export function refreshChatWebSocketSubscription(sessionId: string): void {
  if (socket?.readyState === WebSocket.OPEN) {
    console.log('[stream-trace] ws subscribe', {
      sessionId,
      sinceSeq: latestSequences.get(sessionId) ?? 0,
      source: 'refresh',
    });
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
  console.log('[stream-trace] ws reset sequence', {
    sessionId,
    previousSeq: latestSequences.get(sessionId) ?? 0,
  });
  latestSequences.delete(sessionId);
  if (typeof minimumStartedAt === 'number') {
    minimumStartedAts.set(sessionId, minimumStartedAt);
  } else {
    minimumStartedAts.delete(sessionId);
  }
}

export function getChatWebSocketConnected(): boolean {
  return connectionState === 'connected';
}

export function getChatWebSocketConnectionState(): ChatWebSocketConnectionState {
  return connectionState;
}

export function subscribeChatWebSocketConnection(listener: () => void): () => void {
  connectionListeners.add(listener);
  return () => connectionListeners.delete(listener);
}
