import { NextResponse } from 'next/server';
import { getPendingCollects } from '@/lib/pending-collects';
import { getStreamRegistry } from '@/lib/stream-registry';

export const runtime = 'nodejs';

const SHUTDOWN_DRAIN_MS = 4_000;

function isDevelopmentLoopbackRequest(request: Request): boolean {
  if (process.env.NODE_ENV !== 'development') return false;

  const hostname = new URL(request.url).hostname;
  return hostname === '127.0.0.1' || hostname === '::1' || hostname === 'localhost';
}

function waitForShutdown(tasks: Promise<unknown>[]): Promise<boolean> {
  if (tasks.length === 0) return Promise.resolve(true);

  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(false), SHUTDOWN_DRAIN_MS);
    Promise.allSettled(tasks).then((results) => {
      clearTimeout(timeout);
      resolve(results.every(result => result.status === 'fulfilled'));
    });
  });
}

/**
 * Stop active chats before Electron tears down the local server. The collector
 * owns SQLite persistence, so wait briefly for it to flush interrupted output.
 */
export async function POST(request: Request) {
  const shutdownToken = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
  const authorization = request.headers.get('authorization');
  const authenticated = !!shutdownToken && authorization === `Bearer ${shutdownToken}`;
  if (!authenticated && !isDevelopmentLoopbackRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const registry = getStreamRegistry();
  const sessionIds = registry.getActiveSessionIds();
  const collectors = getPendingCollects();
  const completions = sessionIds.map((sessionId) => registry.waitForCompletion(sessionId));

  for (const sessionId of sessionIds) registry.interrupt(sessionId);

  const drained = await waitForShutdown([...collectors, ...completions]);
  return NextResponse.json({ drained, interruptedSessionIds: sessionIds });
}
