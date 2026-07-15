import { useEffect, useRef, useState } from 'react';

export interface ChatWebSocketMessage {
  type: 'ping' | 'pong' | 'event' | 'snapshot' | 'unsubscribed';
  sessionId?: string;
  event?: Record<string, unknown>;
  snapshot?: Record<string, unknown>;
}

export interface ChatWebSocketState {
  connected: boolean;
  subscribe: (sessionId: string, handler: (message: ChatWebSocketMessage) => void) => void;
  unsubscribe: (sessionId: string) => void;
}

const PING_TIMEOUT_MS = 15_000;
const RECONNECT_DELAYS = [0, 100, 500, 1000, 2000, 4000, 8000, 16000, 30000];

async function getWebSocketPort(): Promise<number> {
  if (typeof window !== 'undefined' && window.electronAPI?.env?.getWebSocketPort) {
    return window.electronAPI.env.getWebSocketPort();
  }
  const port = parseInt(window.location.port || '3000', 10);
  return port + 1;
}

export function useChatWebSocket(): ChatWebSocketState {
  const connectedRef = useRef(false);
  const [, forceUpdate] = useState({});
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectAttemptRef = useRef(0);
  const pingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handlersRef = useRef<Map<string, (message: ChatWebSocketMessage) => void>>(new Map());
  const connectingRef = useRef(false);
  const connectRef = useRef<() => Promise<void>>(async () => {});

  const setConnected = (value: boolean) => {
    if (connectedRef.current !== value) {
      connectedRef.current = value;
      forceUpdate({});
    }
  };

  const schedulePing = () => {
    if (pingTimerRef.current) clearTimeout(pingTimerRef.current);
    pingTimerRef.current = setTimeout(() => {
      wsRef.current?.close();
    }, PING_TIMEOUT_MS);
  };

  const clearPing = () => {
    if (pingTimerRef.current) {
      clearTimeout(pingTimerRef.current);
      pingTimerRef.current = null;
    }
  };

  const connect = async () => {
    if (wsRef.current || connectingRef.current) return;
    connectingRef.current = true;

    try {
      const port = await getWebSocketPort();
      const ws = new WebSocket(`ws://127.0.0.1:${port}`);
      wsRef.current = ws;

      ws.onopen = () => {
        reconnectAttemptRef.current = 0;
        setConnected(true);
        clearPing();
        schedulePing();

        for (const sessionId of handlersRef.current.keys()) {
          ws.send(JSON.stringify({ type: 'subscribe', sessionId }));
        }
      };

      ws.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data) as ChatWebSocketMessage;

          if (message.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong' }));
            clearPing();
            schedulePing();
            return;
          }

          if (message.type === 'pong') {
            clearPing();
            schedulePing();
            return;
          }

          const sessionId = message.sessionId;
          if (sessionId) {
            handlersRef.current.get(sessionId)?.(message);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        wsRef.current = null;
        setConnected(false);
        clearPing();
        const delay = RECONNECT_DELAYS[Math.min(reconnectAttemptRef.current, RECONNECT_DELAYS.length - 1)];
        reconnectAttemptRef.current += 1;
        setTimeout(() => { connectRef.current(); }, delay);
      };

      ws.onerror = () => {
        ws.close();
      };
    } catch {
      wsRef.current = null;
      const delay = RECONNECT_DELAYS[Math.min(reconnectAttemptRef.current, RECONNECT_DELAYS.length - 1)];
      reconnectAttemptRef.current += 1;
      setTimeout(() => { connectRef.current(); }, delay);
    } finally {
      connectingRef.current = false;
    }
  };

  connectRef.current = connect;

  const subscribe = (sessionId: string, handler: (message: ChatWebSocketMessage) => void) => {
    handlersRef.current.set(sessionId, handler);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'subscribe', sessionId }));
    } else if (!wsRef.current && !connectingRef.current) {
      connect();
    }
  };

  const unsubscribe = (sessionId: string) => {
    handlersRef.current.delete(sessionId);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'unsubscribe', sessionId }));
    }
  };

  useEffect(() => {
    connectRef.current();
    return () => {
      clearPing();
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, []);

  return {
    connected: connectedRef.current,
    subscribe,
    unsubscribe,
  };
}
