import { NextRequest } from 'next/server';
import { getDb } from '@/lib/db';
import { searchAppSessions } from '@/lib/session-store/global-search';
import { HistoryReloadRequired } from '@/lib/session-store/app-history';

export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const data = await searchAppSessions(getDb(), params.get('q') ?? '', {
      limit: Number(params.get('limit')) || 20,
      cursor: params.get('cursor') ?? undefined,
      workingDirectory: params.get('workspace') ?? undefined,
    });
    return Response.json({ ...data, indexStatus: {status:'ready',processed:data.results.length,total:data.results.length} });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'Search failed' },
      { status: error instanceof HistoryReloadRequired ? 409 : 500 },
    );
  }
}
