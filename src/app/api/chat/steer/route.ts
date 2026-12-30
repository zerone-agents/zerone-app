import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { getStreamRegistry } from '@/lib/stream-registry';
import { getDb, getSession, setSessionRuntimeStatus } from '@/lib/db';
import { ContinueClaimStore } from '@/lib/db/continue-claims';
import { wakeOwnerCronTasks } from '@/lib/cron/owner-wake';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function parseItemId(value: unknown): string | undefined | null {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 200) return null;
  return value;
}

/** Arm (or cancel) an interrupt that fires only at an SDK-safe turn boundary. */
export async function POST(request: NextRequest) {
  try {
    const { sessionId, cancel, itemId: rawItemId } = await request.json() as {
      sessionId?: string; cancel?: boolean; itemId?: unknown;
    };
    if (!sessionId) return NextResponse.json({ error: 'sessionId is required' }, { status: 400 });
    const parsedItemId = parseItemId(rawItemId);
    if (parsedItemId === null) return NextResponse.json({ error: 'itemId must be a non-empty string' }, { status: 400 });

    const session = getSession(sessionId);
    if (!session) return NextResponse.json({ pending: false });

    const registry = getStreamRegistry();
    const db = getDb();
    const claims = new ContinueClaimStore(db);
    if (cancel) {
      let itemState: string = 'withdrawn';
      if (parsedItemId) {
        const withdrawn = claims.withdrawPendingSteer(sessionId, parsedItemId);
        if (withdrawn) registry.cancelSteer(sessionId, withdrawn.item_id);
        itemState = claims.getPendingSteer(sessionId, parsedItemId)?.state ?? 'withdrawn';
      } else {
        const pending = claims.listPendingSteers(sessionId);
        if (pending.length > 1) {
          return NextResponse.json({
            error: 'itemId is required when multiple pending steer items exist',
            pending: false,
          }, { status: 400 });
        }
        if (pending.length === 1) {
          const withdrawn = claims.withdrawPendingSteer(sessionId, pending[0].item_id);
          if (withdrawn) registry.cancelSteer(sessionId, withdrawn.item_id);
          itemState = claims.getPendingSteer(sessionId, pending[0].item_id)?.state ?? 'withdrawn';
        }
      }
      if (session.runtime_status !== 'idle') setSessionRuntimeStatus(sessionId, 'running');
      // Withdrawing steer (especially the last pending item) removes the busy
      // condition; nudge the shared lightweight hook so owner Cron windows run
      // now instead of waiting for the next timer tick. pump() itself re-checks
      // session busy/lock state and never preempts an active generation.
      wakeOwnerCronTasks();
      // Preserve the legacy JSON body shape exactly; communicate per-item
      // terminal state out-of-band in a header for withdrawal reconciliation.
      return NextResponse.json({ pending: false }, { headers: { 'x-steer-item-state': itemState } });
    }
    if (session.runtime_status === 'idle') {
      return NextResponse.json({ pending: false });
    }

    // Stable queue item identity lets withdraw/delivery affect exactly one item.
    // Persist and verify the accepted item BEFORE exposing steering runtime state
    // or an in-memory boundary request.
    const itemId = parsedItemId ?? `legacy-${randomUUID()}`;
    const activeGenerationId = registry.getActiveGenerationId(sessionId)
      ?? (db.prepare(`SELECT r.active_generation_id
        FROM stream_session_revisions r
        JOIN stream_generations g ON g.session_id=r.session_id AND g.generation_id=r.active_generation_id
        WHERE r.session_id=? AND g.state='running' AND g.interrupted_at IS NULL AND g.commit_token IS NULL`)
        .pluck().get(sessionId) as string | null | undefined) ?? null;
    let accepted = false;
    try {
      accepted = claims.acceptPendingSteer(sessionId, itemId, activeGenerationId);
    } catch (error) {
      return NextResponse.json({
        error: error instanceof Error ? error.message : 'Failed to persist pending steer',
        pending: false,
      }, { status: 500 });
    }
    if (!accepted) {
      const state = claims.getPendingSteer(sessionId, itemId)?.state;
      if (state === 'withdrawn' || state === 'delivered') {
        return NextResponse.json({ pending: false });
      }
      return NextResponse.json({
        error: 'Pending steer was not persisted',
        pending: false,
      }, { status: 500 });
    }
    setSessionRuntimeStatus(sessionId, 'steering');
    registry.requestSteer(sessionId, itemId);
    return NextResponse.json({ pending: true });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
