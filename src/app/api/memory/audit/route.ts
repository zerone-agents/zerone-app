import { NextRequest, NextResponse } from 'next/server';
import { getSetting, setSetting } from '@/lib/db';
import { MemoryStore } from '@/lib/memory/store';

const store = new MemoryStore();
const FOOTPRINTS_SEEN_CURSOR_SETTING = 'memory_footprints_seen_cursor';

function unreadStatus() {
  const latestCursor = store.getAuditCursor();
  const savedCursor = getSetting(FOOTPRINTS_SEEN_CURSOR_SETTING);
  if (savedCursor === undefined) {
    setSetting(FOOTPRINTS_SEEN_CURSOR_SETTING, String(latestCursor));
    return { unread: false };
  }
  const cursor = Number(savedCursor);
  if (!Number.isSafeInteger(cursor) || cursor < 0) {
    setSetting(FOOTPRINTS_SEEN_CURSOR_SETTING, String(latestCursor));
    return { unread: false };
  }
  return { unread: store.hasAuditAfter(cursor) };
}

export async function GET(request: NextRequest) {
  if (request.nextUrl.searchParams.get('unread') === 'true') return NextResponse.json(unreadStatus());
  const limit = Math.min(Math.max(Number(request.nextUrl.searchParams.get('limit') ?? 50), 1), 200);
  const offset = Math.max(Number(request.nextUrl.searchParams.get('offset') ?? 0), 0);
  return NextResponse.json({ events: store.listAudit(limit, offset) });
}

export async function PATCH(request: NextRequest) {
  const body = await request.json().catch(() => null) as { read?: unknown } | null;
  if (body?.read !== true) return NextResponse.json({ error: 'read must be true' }, { status: 400 });
  setSetting(FOOTPRINTS_SEEN_CURSOR_SETTING, String(store.getAuditCursor()));
  return NextResponse.json({ ok: true });
}
