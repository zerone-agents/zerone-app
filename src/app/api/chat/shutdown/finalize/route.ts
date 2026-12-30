import { NextResponse } from 'next/server';
import {
  activateShutdownBatch,
  getDb,
  upgradeShutdownBatchIntent,
  type ShutdownIntent,
} from '@/lib/db';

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
 * Freeze and activate a drained shutdown batch ONLY if the final exit action
 * (`finalIntent`) matches the persisted row (or upgrades monotonically while
 * `activated = 0`). On any mismatch or write failure, batch stays unactivated.
 */
export async function POST(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: {
    shutdownId?: string;
    finalIntent?: ShutdownIntent;
    fromVersion?: string;
    status?: 'completed' | 'degraded';
  } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  if (!body.shutdownId || !body.finalIntent || !body.fromVersion) {
    return NextResponse.json({ error: 'shutdownId, finalIntent, and fromVersion are required' }, { status: 400 });
  }

  try {
    const db = getDb();
    const upgraded = upgradeShutdownBatchIntent(db, body.shutdownId, body.finalIntent, body.fromVersion);
    if (!upgraded.updated || !upgraded.batch || upgraded.batch.intent !== body.finalIntent) {
      return NextResponse.json({ activated: false, code: 'INTENT_MISMATCH_OR_PERSIST_FAILED' }, { status: 409 });
    }
    const activated = activateShutdownBatch(db, body.shutdownId, body.status ?? 'completed');
    return NextResponse.json({
      activated,
      shutdownId: body.shutdownId,
      intent: upgraded.batch.intent,
      fromVersion: upgraded.batch.from_version,
    }, { status: activated ? 200 : 409 });
  } catch {
    return NextResponse.json({ activated: false, code: 'FINALIZE_PERSIST_FAILED' }, { status: 500 });
  }
}
