import { NextRequest, NextResponse } from 'next/server';
import { getStreamRegistry } from '@/lib/stream-registry';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: sessionId } = await params;
  const registry = getStreamRegistry();
  const status = registry.getStatus(sessionId);
  return NextResponse.json(status);
}
