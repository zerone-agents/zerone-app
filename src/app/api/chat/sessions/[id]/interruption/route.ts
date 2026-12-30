import { NextResponse } from 'next/server';
import { getDb, getSession } from '@/lib/db';
import { readChatInterruptionState } from '@/lib/chat-interruption';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Latest interrupted generation for the chat view. Read-only projection used
 * to render the interruption notice and the guarded "continue" entry point.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    if (!getSession(id)) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }
    const interruption = readChatInterruptionState(getDb(), id);
    return NextResponse.json({ interruption }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
