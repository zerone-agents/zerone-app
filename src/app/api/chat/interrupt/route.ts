import { NextRequest, NextResponse } from 'next/server';
import { getConversation, markSessionInterrupted } from '@/lib/conversation-registry';
import { getStreamRegistry } from '@/lib/stream-registry';
import { setSessionRuntimeStatus } from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const { sessionId } = await request.json();

    if (!sessionId) {
      return NextResponse.json({ error: 'sessionId is required' }, { status: 400 });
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

    // 3. Always clear the DB runtime status and release any session lock so the
    // session is no longer considered busy, even if the above in-memory steps
    // failed or ran in a different worker.
    try {
      setSessionRuntimeStatus(sessionId, 'idle');
    } catch {
      // ignore
    }
    try {
      // Release all locks for this session — we don't know which lock_id was used
      // in the other worker, so delete by session_id.
      const db = (await import('@/lib/db/connection')).getDb();
      db.prepare('DELETE FROM session_runtime_locks WHERE session_id = ?').run(sessionId);
    } catch {
      // ignore
    }

    return NextResponse.json({ interrupted });
  } catch (error) {
    console.error('[interrupt] Failed to interrupt:', error);
    return NextResponse.json({ interrupted: false, error: String(error) });
  }
}
