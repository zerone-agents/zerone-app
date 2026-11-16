import { NextRequest } from 'next/server';
import { getSession } from '@/lib/db/sessions';
import { consumePreviewRequestProof } from '@/lib/preview-credential-vault';
import { loadPreviewNativeBinding } from '@/lib/preview-native-loader';
import { PreviewFormatError, SessionPreviewReader } from '@/lib/session-preview-reader';
import { PREVIEW_AUTH_HEADER } from '@/lib/preview-window-auth';
import { PreviewSourceLimitError, validatePreviewSource } from '@/lib/preview-limits';
import { PreviewReadChangedError } from '@/lib/preview-posix-read';
import { getFileLanguage, isTextFile } from '@/lib/files';
import { previewWorkspaceMemory } from '@/lib/preview-workspace-memory';
import { createHash } from 'node:crypto';
import path from 'node:path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Authenticated Electron windows may read only the stored session's roots. */
export async function GET(request: NextRequest): Promise<Response> {
  let readOnlyProjection = false;
  try {
    const params = request.nextUrl.searchParams;
    const sessions = params.getAll('session');
    const paths = params.getAll('path');
    const modes = params.getAll('mode');
    if (sessions.length !== 1 || paths.length !== 1 || !sessions[0] || !paths[0] || modes.length > 1 || (modes.length === 1 && modes[0] !== 'edit')) {
      return new Response('Preview unavailable', { status: 403, headers: { 'Cache-Control': 'no-store' } });
    }
    if (!consumePreviewRequestProof(request.headers.get(PREVIEW_AUTH_HEADER) ?? '', 'GET', request.url)) {
      return new Response('Preview unavailable', { status: 403, headers: { 'Cache-Control': 'no-store' } });
    }
    const session = getSession(sessions[0]);
    const memory = await previewWorkspaceMemory(session, paths[0]);
    if (memory) {
      readOnlyProjection = true;
      if (modes.length) return new Response('Preview unavailable', { status: 403, headers: { 'Cache-Control': 'no-store' } });
      const currentSession = getSession(sessions[0]);
      if (!currentSession || currentSession.working_directory !== session?.working_directory) {
        return new Response('Preview unavailable', { status: 403, headers: { 'Cache-Control': 'no-store' } });
      }
      validatePreviewSource(memory.length);
      return new Response(new Uint8Array(memory), { headers: {
        'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'X-File-Version': createHash('sha256').update(memory).digest('hex'), 'X-File-Editable': '0',
        'X-File-Language': 'markdown', 'Content-Security-Policy': "default-src 'none'; sandbox",
      } });
    }
    const reader = new SessionPreviewReader(
      () => true, // The exact request was authenticated and consumed above.
      getSession,
      loadPreviewNativeBinding(),
    );
    const result = await reader.readVersioned(request.headers.get(PREVIEW_AUTH_HEADER) ?? '', request.url);
    let editable = false;
    const filePath = request.nextUrl.searchParams.get('path');
    if (filePath && isTextFile(filePath) && !result.content.includes(0)) {
      try { new TextDecoder('utf-8', { fatal: true }).decode(result.content); editable = true; } catch { /* Binary or invalid text stays read-only. */ }
    }
    return new Response(new Uint8Array(result.content), {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-File-Version': result.version,
        'X-File-Editable': editable ? '1' : '0',
        'X-File-Language': editable && filePath ? getFileLanguage(path.extname(filePath)) : 'plaintext',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  } catch (error) {
    if (error instanceof PreviewReadChangedError) return new Response('File changed while reading', { status: 409, headers: { 'Cache-Control': 'no-store' } });
    if (error instanceof PreviewFormatError) return new Response('Unsupported or unsafe preview format', { status: 422, headers: { 'Cache-Control': 'no-store' } });
    if (error instanceof PreviewSourceLimitError) {
      const filePath = request.nextUrl.searchParams.get('path');
      return new Response(null, { status: 200, headers: { 'Cache-Control': 'no-store', 'X-Preview-Status': 'too-large', 'X-File-Editable': !readOnlyProjection && filePath && isTextFile(filePath) ? '1' : '0' } });
    }
    return new Response('Preview unavailable', { status: 403, headers: { 'Cache-Control': 'no-store' } });
  }
}
