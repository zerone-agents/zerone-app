import { NextResponse } from 'next/server';
import { applyTrustedAccountSync } from '@/lib/db';
import { wakeOwnerCronTasks } from '@/lib/cron/owner-wake';

export const runtime = 'nodejs';

function isAuthorized(request: Request): boolean {
  const token = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
  return Boolean(token) && request.headers.get('authorization') === `Bearer ${token}`;
}

/**
 * Internal-only trusted account sync from the Electron main process auth state.
 * accountKey is JSON [tenant_id, user.id] (same format as Electron's
 * getTrustedAccountKey()); null means signed out / auth not ready -> Cron pauses.
 */
export async function POST(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  let body: {
    accountKey?: unknown;
    launchId?: unknown;
    launch?: unknown;
    serviceId?: unknown;
    service?: unknown;
    serviceEpoch?: unknown;
    epoch?: unknown;
    seq?: unknown;
  };
  try {
    body = await request.json() as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const accountKey = body.accountKey;
  if (accountKey !== null && (typeof accountKey !== 'string' || accountKey.trim().length === 0 || accountKey.length > 512)) {
    return NextResponse.json({ error: 'accountKey must be a non-empty string or null' }, { status: 400 });
  }
  const rawLaunch = body.launchId ?? body.launch;
  if (typeof rawLaunch !== 'string' || rawLaunch.trim().length === 0 || rawLaunch.length > 256) {
    return NextResponse.json({ error: 'launchId must be a non-empty string' }, { status: 400 });
  }
  const rawService = body.serviceId ?? body.serviceEpoch ?? body.epoch ?? body.service;
  const serviceId = typeof rawService === 'number' && Number.isFinite(rawService)
    ? String(rawService)
    : typeof rawService === 'string' ? rawService.trim() : '';
  if (!serviceId || serviceId.length > 128) {
    return NextResponse.json({ error: 'serviceId/epoch must be a non-empty string or finite number' }, { status: 400 });
  }
  if (typeof body.seq !== 'number' || !Number.isInteger(body.seq) || body.seq < 0 || body.seq > Number.MAX_SAFE_INTEGER) {
    return NextResponse.json({ error: 'seq must be a non-negative safe integer' }, { status: 400 });
  }
  const launchId = rawLaunch.trim();
  const normalized = typeof accountKey === 'string' ? accountKey : null;
  const outcome = applyTrustedAccountSync({ accountKey: normalized, launchId, serviceId, seq: body.seq });
  if (!outcome.applied) {
    return NextResponse.json({
      ok: false,
      applied: false,
      code: 'STALE_ACCOUNT_SYNC',
      error: 'Stale account sync event ignored',
      accountKey: outcome.currentAccountKey,
      launchId: outcome.currentLaunchId,
      serviceId: outcome.currentServiceId,
      seq: outcome.currentSeq,
    }, { status: 409 });
  }
  // Accepted event: refresh owner pause reasons immediately and resume paused windows on restore.
  wakeOwnerCronTasks();
  return NextResponse.json({ ok: true, applied: true, accountKey: normalized, launchId, serviceId, seq: body.seq });
}
