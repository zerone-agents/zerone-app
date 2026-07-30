import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';

let backgroundMaintenanceStarted = false;

async function ensureBackgroundMaintenanceStarted(): Promise<void> {
  if (backgroundMaintenanceStarted) return;

  const {
    initDreamScheduler,
    initMemorySummaryScheduler,
    reconcileBackgroundMaintenanceAfterStartup,
  } = await import('@/lib/agent-client');

  initMemorySummaryScheduler();
  initDreamScheduler();
  backgroundMaintenanceStarted = true;

  const timer = setTimeout(() => {
    void reconcileBackgroundMaintenanceAfterStartup().catch((err) => {
      console.error(
        '[health] Failed to reconcile memory maintenance after startup:',
        err instanceof Error ? err.message : err,
      );
    });
  }, 0);
  timer.unref?.();
}

export async function GET() {
  try {
    getDb();
    await ensureBackgroundMaintenanceStarted();
    return NextResponse.json({ status: 'ok' });
  } catch (err) {
    return NextResponse.json(
      { status: 'error', error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
