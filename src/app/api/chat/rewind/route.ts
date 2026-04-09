import { NextRequest, NextResponse } from 'next/server';
import { getConversation } from '@/lib/conversation-registry';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * @deprecated Use /api/chat/rollback instead. This endpoint only supports
 * file rewind during an active stream (Query in memory). The new rollback
 * endpoint handles both message truncation and file rewind with on-demand
 * Query resurrection.
 */
export async function POST(request: NextRequest) {
  try {
    const { sessionId, userMessageId, dryRun } = await request.json();

    if (!sessionId || !userMessageId) {
      return NextResponse.json({ error: 'sessionId and userMessageId are required' }, { status: 400 });
    }

    const conversation = getConversation(sessionId);
    if (!conversation) {
      return NextResponse.json({ canRewind: false, error: 'No active conversation' });
    }

    // rewindFiles() is not available in open-agent-sdk's Agent class.
    // File checkpointing was a claude-agent-sdk-specific feature.
    return NextResponse.json({ canRewind: false, error: 'File rewind is not supported with the current SDK' });
  } catch (error) {
    console.error('[rewind] Failed to rewind:', error);
    return NextResponse.json({ canRewind: false, error: String(error) });
  }
}
