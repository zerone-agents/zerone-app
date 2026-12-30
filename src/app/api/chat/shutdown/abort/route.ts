import { NextResponse } from 'next/server';
import { getProcessIdentity } from '@/lib/db';
import { abortShutdownChoice } from '@/lib/shutdown-gate';

export const runtime = 'nodejs';

function isAuthorized(request: Request): boolean {
  const shutdownToken = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
  const authorization = request.headers.get('authorization');
  if (shutdownToken && authorization === `Bearer ${shutdownToken}`) return true;
  if (process.env.NODE_ENV !== 'development') return false;
  const hostname = new URL(request.url).hostname;
  return hostname === '127.0.0.1' || hostname === '::1' || hostname === 'localhost';
}

export async function POST(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: { shutdownId?: string } = {};
  try {
    body = (await request.json()) as { shutdownId?: string };
  } catch {
    return NextResponse.json({ error: 'shutdownId is required' }, { status: 400 });
  }
  if (!body.shutdownId || typeof body.shutdownId !== 'string') {
    return NextResponse.json({ error: 'shutdownId is required' }, { status: 400 });
  }

  const outcome = abortShutdownChoice(body.shutdownId, getProcessIdentity());
  if (!outcome.ok) {
    return NextResponse.json({
      error: outcome.code === 'SHUTDOWN_ALREADY_DRAINING'
        ? 'Shutdown already started draining'
        : 'Shutdown not found',
      code: outcome.code,
    }, { status: outcome.code === 'SHUTDOWN_ALREADY_DRAINING' ? 409 : 404 });
  }
  return NextResponse.json(outcome.result, { status: 200 });
}
