import { NextRequest, NextResponse } from 'next/server';
import { getConversation, markSessionInterrupted } from '@/lib/conversation-registry';
import { getStreamRegistry } from '@/lib/stream-registry';
import { ContinueClaimStore, getDb } from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const { sessionId } = await request.json();

    if (!sessionId) {
      return NextResponse.json({ error: 'sessionId is required' }, { status: 400 });
    }

    // Stop-first: persist stop intent and revoke pre-start continuation claims
    // synchronously before any asynchronous interrupt / agent teardown.
    try {
      new ContinueClaimStore(getDb()).recordUserStopIntent(sessionId);
    } catch (error) {
      console.error('[interrupt] Failed to persist stop intent:', error);
    }

    let interrupted = false;

    // 1. Try the in-memory conversation (fast path for current renderer session).
    const conversation = getConversation(sessionId);
    if (conversation) {
      markSessionInterrupted(sessionId);
      await conversation.interrupt();
      interrupted = true;
    }

    // 2. Also interrupt the server-side StreamRegistry. The registry may live
    // in a different Next.js worker, but if it happens to be in this process it
    // will abort the Agent runtime stream and trigger completion.
    try {
      const registry = getStreamRegistry();
      registry.interrupt(sessionId);
      interrupted = true;
    } catch {
      // ignore
    }

    // Stopping the producer is not a persistence barrier. The collector retains
    // the lock (including across save retries) and sets idle after committing.
    // Missing local runtime state does not prove another worker has finished;
    // stale ownership is handled by startup recovery and lock expiry instead.

    return NextResponse.json({ interrupted });
  } catch (error) {
    console.error('[interrupt] Failed to interrupt:', error);
    return NextResponse.json({ interrupted: false, error: String(error) });
  }
}
