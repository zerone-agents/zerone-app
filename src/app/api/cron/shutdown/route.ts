import { NextResponse } from 'next/server';
import { getCronRuntime } from '@/lib/cron/cron-runtime';

export async function POST(request: Request) {
  const shutdownToken = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
  const authorization = request.headers.get('authorization');
  if (!shutdownToken || authorization !== `Bearer ${shutdownToken}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  await getCronRuntime().stop({ drainMs: 5_000 });
  return NextResponse.json({ ok: true });
}
