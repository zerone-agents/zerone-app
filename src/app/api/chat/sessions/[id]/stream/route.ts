import { NextRequest } from 'next/server';
import { getStreamRegistry } from '@/lib/stream-registry';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: sessionId } = await params;
  const registry = getStreamRegistry();
  const sseStream = registry.subscribe(sessionId);
  console.log('[stream resume] sessionId:', sessionId, 'sseStream:', sseStream ? 'yes' : 'no');
  if (!sseStream) {
    return new Response(null, { status: 404 });
  }
  return new Response(sseStream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Keep-Alive': 'timeout=5',
    },
  });
}
