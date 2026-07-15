import { getWebSocketServer } from '@/lib/ws-server';

/**
 * Next.js instrumentation hook.
 *
 * Runs once per server process startup. We use it to start the WebSocket
 * server that the renderer uses for chat stream events. The HTTP server
 * still serves Next.js pages and API routes as usual.
 */
export function register(): void {
  const httpPort = parseInt(process.env.PORT || '3000', 10);
  const port = parseInt(
    process.env.ZERONE_WS_PORT
      || (process.env.NODE_ENV === 'development' ? String(httpPort + 1) : '0'),
    10,
  );
  if (!port) {
    console.log('[instrumentation] ZERONE_WS_PORT not set; skipping WebSocket server');
    return;
  }

  try {
    getWebSocketServer(port);
    console.log(`[instrumentation] WebSocket server listening on ws://127.0.0.1:${port}`);
  } catch (err) {
    console.error('[instrumentation] Failed to start WebSocket server:', err instanceof Error ? err.message : err);
  }
}
