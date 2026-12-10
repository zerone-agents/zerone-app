import { NextRequest } from 'next/server';
import { getDb } from '@/lib/db/connection';
import { readSessionExport } from '@/lib/session-store/export';
import { SessionImportRequiredError } from '@/lib/session-store/first-access';
import { formatSessionExport } from '@/lib/session-export';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const format = request.nextUrl.searchParams.get('format');
  const locale = request.nextUrl.searchParams.get('locale') ?? 'en';
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if ((format !== 'json' && format !== 'markdown') || (locale !== 'en' && locale !== 'zh')) {
    return Response.json({ error: 'Invalid export format or locale' }, { status: 400, headers });
  }
  try {
    const { id } = await params;
    const snapshot = await readSessionExport(getDb(), id);
    if (!snapshot) return Response.json({ error: 'Session not found' }, { status: 404, headers });
    const result = formatSessionExport(snapshot, format, locale);
    const filename = encodeURIComponent(result.filename).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    return new Response(result.body, { headers: {
      ...headers,
      'Content-Type': result.contentType,
      'Content-Disposition': `attachment; filename="conversation.${format === 'json' ? 'json' : 'md'}"; filename*=UTF-8''${filename}`,
    } });
  } catch (error) {
    if (error instanceof SessionImportRequiredError) {
      return Response.json({ code: 'SESSION_IMPORT_REQUIRED', error: 'Session history must be imported before export' }, { status: 409, headers });
    }
    console.error('[session-export] Export failed', error);
    return Response.json({ error: 'Unable to export conversation' }, { status: 500, headers });
  }
}
