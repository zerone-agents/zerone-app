import { NextRequest } from 'next/server';
import { getSessionSearchIndexStatus, searchActiveSessions } from '@/lib/db';

export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const data = searchActiveSessions(params.get('q') ?? '', {
      limit: Number(params.get('limit')) || 20,
      cursor: params.get('cursor') ?? undefined,
      workingDirectory: params.get('workspace') ?? undefined,
    });
    return Response.json({ ...data, indexStatus: getSessionSearchIndexStatus() });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'Search failed' },
      { status: 500 },
    );
  }
}
