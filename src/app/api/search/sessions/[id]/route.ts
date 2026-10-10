import { NextRequest } from 'next/server';
import { getSession, getDb } from '@/lib/db';
import { searchAppMessages } from '@/lib/session-store/app-search';
import { HistoryReloadRequired } from '@/lib/session-store/app-history';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const session = getSession(id);
    if (!session || session.hidden || session.status !== 'active') {
      return Response.json({ error: 'Session not found' }, { status: 404 });
    }
    const query = request.nextUrl.searchParams;
    const results = await searchAppMessages(getDb(), id, query.get('q') ?? '', {
      limit: Number(query.get('limit')) || 100,
      cursor: query.get('cursor') ?? undefined,
    });
    return Response.json({ ...results, indexStatus: {status:'ready',processed:results.total,total:results.total} });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'Search failed' },
      { status: error instanceof HistoryReloadRequired ? 409 : 500 },
    );
  }
}
