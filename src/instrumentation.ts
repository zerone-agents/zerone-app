import { getWebSocketServer } from '@/lib/ws-server';
import { createDiagnosticLogger, installDiagnosticConsoleLogger } from '@/lib/diagnostic-log';

/**
 * Next.js instrumentation hook.
 *
 * Runs once per server process startup. We use it to start the WebSocket
 * server that the renderer uses for chat stream events. The HTTP server
 * still serves Next.js pages and API routes as usual.
 */
export async function register(): Promise<void> {
  installDiagnosticConsoleLogger('server');
  const diagnosticLog = createDiagnosticLogger({ source: 'server' });
  diagnosticLog.info('server-starting', { runtime: process.env.NEXT_RUNTIME, port: process.env.PORT });

  // Instrumentation is evaluated for both Node.js and Edge bundles. Keep the
  // Cron runtime (SQLite + SDK native dependencies) out of the Edge graph.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { getCronRuntime } = await import('@/lib/cron/cron-runtime');
    void getCronRuntime().start().catch((err) => {
      console.error('[instrumentation] Failed to start Cron runtime:', err instanceof Error ? err.message : err);
    });

    try {
      const {
        initDreamScheduler,
        initMemorySummaryScheduler,
        reconcileBackgroundMaintenanceAfterStartup,
      } = await import('@/lib/agent-client');
      initMemorySummaryScheduler();
      initDreamScheduler();
      const timer = setTimeout(() => {
        void reconcileBackgroundMaintenanceAfterStartup().catch((err) => {
          console.error('[instrumentation] Failed to reconcile memory maintenance after startup:', err instanceof Error ? err.message : err);
        });
      }, 0);
      timer.unref?.();
    } catch (err) {
      console.error('[instrumentation] Failed to start memory schedulers:', err instanceof Error ? err.message : err);
      throw err;
    }
  }

  const httpPort = parseInt(process.env.PORT || '3000', 10);
  const port = parseInt(
    process.env.ZERONE_WS_PORT
      || (process.env.NODE_ENV === 'development' ? String(httpPort + 1) : '0'),
    10,
  );
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    console.log('[instrumentation] ZERONE_WS_PORT is not valid; skipping WebSocket server');
    return;
  }

  try {
    getWebSocketServer(port);
    diagnosticLog.info('websocket-server-listening', { port });
    console.log(`[instrumentation] WebSocket server listening on ws://127.0.0.1:${port}`);
  } catch (err) {
    console.error('[instrumentation] Failed to start WebSocket server:', err instanceof Error ? err.message : err);
  }
}
