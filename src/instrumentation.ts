/**
 * Next.js instrumentation hook — runs once when the server starts.
 * Used to initialize runtime log capture for the Doctor export feature.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const path = await import('node:path');
    const os = await import('node:os');
    const binDir = path.join(os.homedir(), '.yione', 'bin');
    const currentPath = process.env.PATH || '';
    if (!currentPath.includes(binDir)) {
      process.env.PATH = `${binDir}${path.delimiter}${currentPath}`;
    }

    const { initRuntimeLog } = await import('@/lib/runtime-log');
    initRuntimeLog();

    const { initDreamScheduler, initMemorySummaryScheduler } = await import('@/lib/agent-client');
    initDreamScheduler();
    initMemorySummaryScheduler();
  }
}
