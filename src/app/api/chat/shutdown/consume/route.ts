import { NextResponse } from 'next/server';
import { consumeAdjacentShutdownBatchOnce } from '@/lib/auto-resume-boot';
import { acquireAutoResumeSessionLock, createAutoResumeDispatcher } from '@/lib/auto-resume-dispatcher';
import { getDb } from '@/lib/db';

export const runtime = 'nodejs';

function isAuthorized(request: Request): boolean {
  const shutdownToken = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
  const authorization = request.headers.get('authorization');
  if (shutdownToken && authorization === `Bearer ${shutdownToken}`) return true;
  if (process.env.NODE_ENV !== 'development') return false;
  const hostname = new URL(request.url).hostname;
  return hostname === '127.0.0.1' || hostname === '::1' || hostname === 'localhost';
}

/**
 * Internal startup hook triggered by Electron main once auth is ready.
 * Never accepts arbitrary `reason` overrides; enforces adjacent `boot_id`,
 * `activated=1`, `global_auto_resume=1`, account match, and version change.
 */
export async function POST(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: { currentVersion?: string; currentAccountKey?: string | null } = {};
  try {
    const text = await request.text();
    if (text.trim()) body = JSON.parse(text) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  if (!body.currentVersion || typeof body.currentVersion !== 'string') {
    return NextResponse.json({ error: 'currentVersion is required' }, { status: 400 });
  }

  const db = getDb();
  const outcome = await consumeAdjacentShutdownBatchOnce({
    currentVersion: body.currentVersion,
    currentAccountKey: typeof body.currentAccountKey === 'string' && body.currentAccountKey.length > 0
      ? body.currentAccountKey
      : null,
    acquireLockBeforeClaim: (sessionId) => acquireAutoResumeSessionLock(db, sessionId),
    dispatchReserved: createAutoResumeDispatcher(db),
  });

  return NextResponse.json(outcome, { status: 200 });
}
