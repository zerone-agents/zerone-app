/**
 * Next.js instrumentation hook.
 *
 * Runs once per server process startup. We use it to start the WebSocket
 * server that the renderer uses for chat stream events. The HTTP server
 * still serves Next.js pages and API routes as usual.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;

  const [{ getWebSocketServer }, { createDiagnosticLogger, installDiagnosticConsoleLogger }] = await Promise.all([
    import('@/lib/ws-server'),
    import('@/lib/diagnostic-log'),
  ]);
  installDiagnosticConsoleLogger('server');
  const diagnosticLog = createDiagnosticLogger({ source: 'server' });
  diagnosticLog.info('server-starting', { runtime: process.env.NEXT_RUNTIME, port: process.env.PORT });

  const { getCronRuntime } = await import('@/lib/cron/cron-runtime');
  void getCronRuntime().start()
    .then(() => diagnosticLog.info('cron-scheduler-started'))
    .catch((err) => {
      console.error('[instrumentation] Failed to start Cron runtime:', err instanceof Error ? err.message : err);
    });

  try {
    const {
      initDreamScheduler,
      initMemorySummaryScheduler,
      reconcileBackgroundMaintenanceAfterStartup,
    } = await import('@/lib/agent-client');
    initMemorySummaryScheduler();
    diagnosticLog.info('memory-summary-scheduler-started');
    initDreamScheduler();
    diagnosticLog.info('dream-scheduler-started');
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
  } catch (err) {
    console.error('[instrumentation] Failed to start WebSocket server:', err instanceof Error ? err.message : err);
  }
}
