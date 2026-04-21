import { NextRequest } from 'next/server';
import { getSession, addSystemNotice } from '@/lib/db';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { session_id, content } = body;

    if (!session_id || !content) {
      return Response.json({ error: 'session_id and content are required' }, { status: 400 });
    }

    const session = getSession(session_id);
    if (!session) {
      return Response.json({ error: 'Session not found' }, { status: 404 });
    }

    const message = addSystemNotice(session_id, content);
    return Response.json({ message }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to add system notice';
    return Response.json({ error: message }, { status: 500 });
  }
}
