import { NextRequest, NextResponse } from 'next/server';
import { getSetting, setSetting } from '@/lib/db';
import { getDb } from '@/lib/db';
import { getMemoryService } from '@/lib/memory/service';

const FOOTPRINTS_SEEN_CURSOR_SETTING = 'memory_footprints_seen_cursor';

function unreadStatus() {
  if (getSetting('show_memory_footprints_badge') !== 'true') return { unread: false };
  const latestCursor = Number((getDb().prepare('SELECT COALESCE(MAX(rowid), 0) AS cursor FROM memory_audit_events').get() as { cursor: number }).cursor);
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
  return { unread: (getDb().prepare('SELECT EXISTS(SELECT 1 FROM memory_audit_events WHERE rowid > ?) AS value').get(cursor) as { value: number }).value === 1 };
}

export async function GET(request: NextRequest) {
  if (request.nextUrl.searchParams.get('unread') === 'true') return NextResponse.json(unreadStatus());
  const limit = Math.min(Math.max(Number(request.nextUrl.searchParams.get('limit') ?? 50), 1), 200);
  const offset = Math.max(Number(request.nextUrl.searchParams.get('offset') ?? 0), 0);
  const service = await getMemoryService();
  const [events, workspaces] = await Promise.all([
    service.admin.queryAudit({ limit: limit + offset }),
    service.admin.queryWorkspaces(),
  ]);
  const paths = new Map(workspaces.map((workspace) => [workspace.id, workspace.canonicalPath]));
  return NextResponse.json({ events: events.slice(offset).map((event) => ({
    ...event,
    workspacePath: event.workspaceId ? paths.get(event.workspaceId) ?? null : null,
    createdAt: event.committedAt,
  })) });
}

export async function PATCH(request: NextRequest) {
  const body = await request.json().catch(() => null) as { read?: unknown } | null;
  if (body?.read !== true) return NextResponse.json({ error: 'read must be true' }, { status: 400 });
  const cursor = Number((getDb().prepare('SELECT COALESCE(MAX(rowid), 0) AS cursor FROM memory_audit_events').get() as { cursor: number }).cursor);
  setSetting(FOOTPRINTS_SEEN_CURSOR_SETTING, String(cursor));
  return NextResponse.json({ ok: true });
}
