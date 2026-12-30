import { NextRequest, NextResponse } from 'next/server';
import { getConversation, markSessionInterrupted } from '@/lib/conversation-registry';
import { getStreamRegistry } from '@/lib/stream-registry';
import { ContinueClaimStore, getDb, markSessionStopUnresolved } from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const { sessionId } = await request.json();

    if (!sessionId) {
      return NextResponse.json({ error: 'sessionId is required' }, { status: 400 });
    }

    // Stop-first: persist stop intent and revoke pre-start continuation claims
    // synchronously before any asynchronous interrupt / agent teardown. A
    // persistence failure must never be reported as a successful stop.
    let stopIntent: {
      targetGenerationId: string | null;
      revokedChildGenerationIds: string[];
      pendingChildGenerationIds: string[];
      stoppedPreparationCount?: number;
    };
    try {
      stopIntent = new ContinueClaimStore(getDb()).recordUserStopIntent(sessionId);
    } catch (error) {
      console.error('[interrupt] Failed to persist stop intent:', error);
      markSessionStopUnresolved(sessionId);
      let revokedClaims = 0;
      try {
        const store = new ContinueClaimStore(getDb());
        store.markStopUnresolved(sessionId);
        revokedClaims = store.revokeClaimsAfterStopFailure(sessionId);
      } catch (fallbackError) {
        console.error('[interrupt] Failed to revoke claims after stop-intent failure:', fallbackError);
      }
      // Still attempt a best-effort local abort, but do not claim stop success.
      try {
        const conversation = getConversation(sessionId);
        if (conversation) {
          markSessionInterrupted(sessionId);
          await conversation.interrupt().catch(() => {});
        }
        getStreamRegistry().interrupt(sessionId);
      } catch { /* best effort */ }
      return NextResponse.json({
        interrupted: false,
        accepted: false,
        stopped: false,
        status: 'stop_failed',
        code: 'STOP_INTENT_PERSIST_FAILED',
        error: error instanceof Error ? error.message : String(error),
        revokedClaims,
      }, { status: 500 });
    }

    new ContinueClaimStore(getDb()).clearStopUnresolved(sessionId);
    let localSignalSent = false;

    // 1. Try the in-memory conversation (fast path for current renderer session).
    const conversation = getConversation(sessionId);
    if (conversation) {
      markSessionInterrupted(sessionId);
      await conversation.interrupt();
      localSignalSent = true;
    }

    // 2. Also interrupt the server-side StreamRegistry when the active stream
    // happens to live in this process. Cross-process holders observe the
    // durable stop_intent and abort their own SDK runtime.
    try {
      const registry = getStreamRegistry();
      const activeHere = registry.getSnapshot(sessionId)?.phase === 'active';
      registry.interrupt(sessionId);
      if (activeHere) localSignalSent = true;
    } catch {
      // ignore
    }

    // Distinguish durable acceptance (any process can observe stop_intent from
    // the DB) from an actual local stop signal/teardown. Never claim a remote
    // active producer has already stopped just because the intent was accepted.
    const stopped = localSignalSent;
    const hasActualTarget = !!stopIntent.targetGenerationId
      || stopIntent.revokedChildGenerationIds.length > 0
      || stopIntent.pendingChildGenerationIds.length > 0
      || (stopIntent.stoppedPreparationCount ?? 0) > 0;
    if (!hasActualTarget) {
      return NextResponse.json({
        interrupted: false,
        accepted: false,
        stopped: false,
        status: 'no_active_target',
        targetGenerationId: null,
        revokedChildGenerationIds: [],
        pendingChildGenerationIds: [],
      });
    }
    return NextResponse.json({
      interrupted: stopped,
      accepted: true,
      stopped,
      status: stopped ? 'stopped' : 'stop_requested',
      targetGenerationId: stopIntent.targetGenerationId,
      revokedChildGenerationIds: stopIntent.revokedChildGenerationIds,
      pendingChildGenerationIds: stopIntent.pendingChildGenerationIds,
    });
  } catch (error) {
    console.error('[interrupt] Failed to interrupt:', error);
    return NextResponse.json({
      interrupted: false,
      accepted: false,
      stopped: false,
      status: 'stop_failed',
      error: String(error),
    }, { status: 500 });
  }
}
