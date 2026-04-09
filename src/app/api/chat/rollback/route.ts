import { NextRequest, NextResponse } from 'next/server';
import { getSession, truncateMessagesAfter, getMessageCountAfter } from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { sessionId, rowid, dryRun } = body;

    if (!sessionId || !rowid) {
      return NextResponse.json(
        { success: false, error: 'sessionId and rowid are required' },
        { status: 400 },
      );
    }

    const session = getSession(sessionId);
    if (!session) {
      return NextResponse.json(
        { success: false, error: 'Session not found' },
        { status: 404 },
      );
    }

    const { getDb } = await import('@/lib/db');
    const db = getDb();

    // Get the user message content (to put back in input box)
    const userRow = db.prepare(
      'SELECT content FROM messages WHERE session_id = ? AND rowid = ?'
    ).get(sessionId, rowid) as { content: string | null } | undefined;

    // Truncate from the user message itself (rowid - 1), so the last
    // visible bubble is the assistant reply before the clicked user message.
    // truncateMessagesAfter uses `rowid > N`, so rowid - 1 keeps everything
    // up to and including the message before the clicked user message.
    const keepUpToRowid = rowid - 1;
    const deletedCount = getMessageCountAfter(sessionId, keepUpToRowid);

    if (dryRun) {
      return NextResponse.json({
        success: true,
        deletedCount,
        promptToRestore: userRow?.content ?? null,
      });
    }

    const deleted = truncateMessagesAfter(sessionId, keepUpToRowid);
    return NextResponse.json({
      success: true,
      deletedCount: deleted,
      promptToRestore: userRow?.content ?? null,
    });
  } catch (error) {
    console.error('[rollback] Failed:', error);
    return NextResponse.json(
      { success: false, error: String(error) },
      { status: 500 },
    );
  }
}
