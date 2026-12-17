import { NextRequest } from 'next/server';
import { getDb, getSession } from '@/lib/db';
import { readLegacyArchive } from '@/lib/session-store/legacy-import';
import { readSessionOrigin } from '@/lib/session-store/origins';
import { assertSessionStoreReady } from '@/lib/session-store/cutover';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const headers = { 'Cache-Control': 'no-store' };
  try {
    if (!getSession(id)) return Response.json({ code: 'SESSION_NOT_FOUND' }, { status: 404, headers });
    const db = getDb(); assertSessionStoreReady(db);
    if (readSessionOrigin(db,id)?.origin === 'native') return Response.json({items:[],total:0,nextOffset:null},{headers});
    if (!db.prepare("SELECT 1 FROM sdk_imports WHERE app_session_id=? AND state='imported'").get(id)) {
      return Response.json({ code: 'ARCHIVE_NOT_READY' }, { status: 409, headers });
    }
    const raw = request.nextUrl.searchParams.get('offset') ?? '0';
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) return Response.json({ code: 'INVALID_OFFSET' }, { status: 400, headers });
    const offset = Number(raw);
    const rows = await readLegacyArchive(id, { db });
    const items = rows.slice(offset, offset + 50);
    return Response.json({ items, total: rows.length, nextOffset: offset + items.length < rows.length ? offset + items.length : null }, { headers });
  } catch { return Response.json({ code: 'ARCHIVE_UNAVAILABLE' }, { status: 500, headers }); }
}
