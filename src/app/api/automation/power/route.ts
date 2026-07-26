import { NextResponse } from 'next/server';
import {
  resumeBackgroundMaintenanceFromSystemSleep,
  suspendBackgroundMaintenanceForSystemSleep,
} from '@/lib/agent-client';
import { getCronRuntime } from '@/lib/cron/cron-runtime';

export async function POST(request: Request) {
  const shutdownToken = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
  if (!shutdownToken || request.headers.get('authorization') !== `Bearer ${shutdownToken}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = await request.json() as { action?: string };
  if (body.action === 'suspend') {
    await Promise.all([
      getCronRuntime().suspendForSystemSleep(),
      suspendBackgroundMaintenanceForSystemSleep(),
    ]);
  } else if (body.action === 'resume') {
    await Promise.all([
      getCronRuntime().resumeFromSystemSleep(),
      resumeBackgroundMaintenanceFromSystemSleep(),
    ]);
  } else {
    return NextResponse.json({ error: 'Invalid power action' }, { status: 400 });
  }

  return NextResponse.json({ ok: true });
}
