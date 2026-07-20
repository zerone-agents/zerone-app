import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/db';
import { getStreamRegistry } from '@/lib/stream-registry';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: sessionId } = await params;

  // Prefer the persistent DB runtime_status over the in-memory StreamRegistry,
  // because Next.js may run API routes in different workers/isolates where the
  // global StreamRegistry singleton is not shared.
  const session = getSession(sessionId);
  const dbActive = session && session.runtime_status !== 'idle';

  const registry = getStreamRegistry();
  const registryStatus = registry.getStatus(sessionId);

  const active = dbActive || registryStatus.active;

  return NextResponse.json({
    active,
    phase: registryStatus.phase,
    startedAt: registryStatus.startedAt,
    dbActive,
    registryActive: registryStatus.active,
  });
}
