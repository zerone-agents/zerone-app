/** Server-only startup, loaded exclusively in the Node runtime. */
export async function registerNode(): Promise<void> {
  const { initializePreviewCredential } = await import('@/lib/preview-credential-vault');
  initializePreviewCredential();
  const [{ getWebSocketServer }, { createDiagnosticLogger, installDiagnosticConsoleLogger }] = await Promise.all([
    import('@/lib/ws-server'),
    import('@/lib/diagnostic-log'),
  ]);
  installDiagnosticConsoleLogger('server');
  const diagnosticLog = createDiagnosticLogger({ source: 'server' });
  diagnosticLog.info('server-starting', { runtime: process.env.NEXT_RUNTIME, port: process.env.PORT });
  // Rotate boot_id once per server process so adjacent-boot shutdown recovery
  // has a durable identity before any shutdown or consume call arrives.
  try {
    const { initializeBootStateOnce } = await import('@/lib/auto-resume-boot');
    const boot = initializeBootStateOnce();
    if (boot.rotationSucceeded && boot.bootState) {
      diagnosticLog.info('boot-state-rotated', {
        currentBootId: boot.bootState.current_boot_id,
        hasPrevBoot: boot.bootState.prev_boot_id !== null,
      });
    } else {
      diagnosticLog.warn('boot-state-rotation-failed');
    }
  } catch (err) {
    console.error('[instrumentation] Failed to rotate boot state:', err instanceof Error ? err.message : err);
  }
  const { getCronRuntime } = await import('@/lib/cron/cron-runtime');
  void getCronRuntime().start()
    .then(() => diagnosticLog.info('cron-scheduler-started'))
    .catch((err) => {
      console.error('[instrumentation] Failed to start Cron runtime:', err instanceof Error ? err.message : err);
    });
  const httpPort = parseInt(process.env.PORT || '3000', 10);
  const port = parseInt(
    process.env.ZERONE_WS_PORT || (process.env.NODE_ENV === 'development' ? String(httpPort + 1) : '0'), 10,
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
