import { NextRequest } from 'next/server';
import { getArchivedSessions } from '@/lib/db';
import { purgeArchivedSession } from '@/lib/session-purge';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as { excludeIds?: unknown };
    const excluded = new Set(
      Array.isArray(body.excludeIds) ? body.excludeIds.filter((id): id is string => typeof id === 'string') : [],
    );
    const sessions = getArchivedSessions().filter((session) => !excluded.has(session.id));
    const results = await Promise.allSettled(sessions.map((session) => purgeArchivedSession(session)));
    const deletedSessionIds = sessions
      .filter((_, index) => results[index].status === 'fulfilled')
      .map((session) => session.id);
    const deletedCount = deletedSessionIds.length;
    if (deletedCount !== sessions.length) {
      return Response.json({ deletedCount, deletedSessionIds, total: sessions.length }, { status: 500 });
    }
    return Response.json({ deletedCount, deletedSessionIds });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to delete archived sessions';
    return Response.json({ error: message }, { status: 500 });
  }
}
