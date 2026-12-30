import { NextResponse } from 'next/server';
import { getCronRuntime } from '@/lib/cron/cron-runtime';
import { beginPreparingShutdown } from '@/lib/shutdown-gate';

export async function POST(request: Request) {
  const shutdownToken = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
  const authorization = request.headers.get('authorization');
  if (!shutdownToken || authorization !== `Bearer ${shutdownToken}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Synchronously close the process-shared shutdown gate before drain so pump/
  // registration in other server bundles cannot claim new Cron windows.
  beginPreparingShutdown(`cron-shutdown-${Date.now()}`);
  await getCronRuntime().stop({ drainMs: 5_000 });
  return NextResponse.json({ ok: true });
}
