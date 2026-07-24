import { NextRequest, NextResponse } from 'next/server';
import { MemoryStore } from '@/lib/memory/store';

const store = new MemoryStore();

export async function GET(request: NextRequest) {
  const limit = Math.min(Math.max(Number(request.nextUrl.searchParams.get('limit') ?? 50), 1), 200);
  const offset = Math.max(Number(request.nextUrl.searchParams.get('offset') ?? 0), 0);
  return NextResponse.json({ events: store.listAudit(limit, offset) });
}
