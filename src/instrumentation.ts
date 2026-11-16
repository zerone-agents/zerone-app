/**
 * Next.js instrumentation hook.
 *
 * Runs once per server process startup. We use it to start the WebSocket
 * server that the renderer uses for chat stream events. The HTTP server
 * still serves Next.js pages and API routes as usual.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { registerNode } = await import('./instrumentation-node');
    await registerNode();
  }
}
