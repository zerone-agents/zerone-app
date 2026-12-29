import { NextRequest, NextResponse } from 'next/server';
import { getStreamRegistry } from '@/lib/stream-registry';
import { getDb, getSession, setSessionRuntimeStatus } from '@/lib/db';
import { ContinueClaimStore } from '@/lib/db/continue-claims';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Arm (or cancel) an interrupt that fires only at an SDK-safe turn boundary. */
export async function POST(request: NextRequest) {
  try {
    const { sessionId, cancel } = await request.json() as { sessionId?: string; cancel?: boolean };
    if (!sessionId) return NextResponse.json({ error: 'sessionId is required' }, { status: 400 });

    const session = getSession(sessionId);
    if (!session) return NextResponse.json({ pending: false });

    const registry = getStreamRegistry();
    const db = getDb();
    const claims = new ContinueClaimStore(db);
    if (cancel) {
      registry.cancelSteer(sessionId);
      // Explicit withdrawal releases the durable pending-steer handoff block
      // even after shutdown already returned runtime_status to idle.
      claims.clearPendingSteer(sessionId);
      if (session.runtime_status !== 'idle') setSessionRuntimeStatus(sessionId, 'running');
      return NextResponse.json({ pending: false });
    }
    if (session.runtime_status === 'idle') {
      return NextResponse.json({ pending: false });
    }

    // The registry is process-local under Next.js. Persisting the request lets
    // the worker which owns the Agent observe it at the next safe boundary.
    // Record the pending handoff intent against the actual in-flight
    // generation so its old task cannot be manually continued before the
    // queued steering message is delivered or explicitly withdrawn.
    setSessionRuntimeStatus(sessionId, 'steering');
    const activeGenerationId = registry.getActiveGenerationId(sessionId)
      ?? (db.prepare('SELECT active_generation_id FROM stream_session_revisions WHERE session_id=?')
        .pluck().get(sessionId) as string | null | undefined);
    claims.markPendingSteer(sessionId, activeGenerationId);
    registry.requestSteer(sessionId);
    return NextResponse.json({ pending: true });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
