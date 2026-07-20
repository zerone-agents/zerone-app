import { NextResponse } from 'next/server';
import { getCronRuntime } from '@/lib/cron/cron-runtime';

export async function POST() {
  await getCronRuntime().stop({ drainMs: 5_000 });
  return NextResponse.json({ ok: true });
}
