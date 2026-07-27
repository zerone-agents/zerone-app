import { NextRequest, NextResponse } from 'next/server';
import { getStreamRegistry } from '@/lib/stream-registry';
import { getSession, setSessionRuntimeStatus } from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Arm (or cancel) an interrupt that fires only at an SDK-safe turn boundary. */
export async function POST(request: NextRequest) {
  try {
    const { sessionId, cancel } = await request.json() as { sessionId?: string; cancel?: boolean };
    if (!sessionId) return NextResponse.json({ error: 'sessionId is required' }, { status: 400 });

    const session = getSession(sessionId);
    if (!session || session.runtime_status === 'idle') {
      return NextResponse.json({ pending: false });
    }

    const registry = getStreamRegistry();
    if (cancel) {
      registry.cancelSteer(sessionId);
      setSessionRuntimeStatus(sessionId, 'running');
      return NextResponse.json({ pending: false });
    }

    // The registry is process-local under Next.js. Persisting the request lets
    // the worker which owns the Agent observe it at the next safe boundary.
    setSessionRuntimeStatus(sessionId, 'steering');
    registry.requestSteer(sessionId);
    return NextResponse.json({ pending: true });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
