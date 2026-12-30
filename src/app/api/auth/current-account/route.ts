import { NextResponse } from 'next/server';
import { setCurrentAccountKey } from '@/lib/db';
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
  let body: { accountKey?: unknown };
  try {
    body = await request.json() as { accountKey?: unknown };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const accountKey = body.accountKey;
  if (accountKey !== null && (typeof accountKey !== 'string' || accountKey.trim().length === 0 || accountKey.length > 512)) {
    return NextResponse.json({ error: 'accountKey must be a non-empty string or null' }, { status: 400 });
  }
  const normalized = typeof accountKey === 'string' ? accountKey : null;
  setCurrentAccountKey(normalized);
  // Refresh owner pause reasons immediately and resume paused windows on restore.
  wakeOwnerCronTasks();
  return NextResponse.json({ ok: true, accountKey: normalized });
}
