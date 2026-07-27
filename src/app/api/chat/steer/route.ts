import { NextRequest, NextResponse } from 'next/server';
import { getStreamRegistry } from '@/lib/stream-registry';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Arm (or cancel) an interrupt that fires only at an SDK-safe turn boundary. */
export async function POST(request: NextRequest) {
  try {
    const { sessionId, cancel } = await request.json() as { sessionId?: string; cancel?: boolean };
    if (!sessionId) return NextResponse.json({ error: 'sessionId is required' }, { status: 400 });

    const registry = getStreamRegistry();
    if (cancel) {
      registry.cancelSteer(sessionId);
      return NextResponse.json({ pending: false });
    }
    return NextResponse.json({ pending: registry.requestSteer(sessionId) });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
