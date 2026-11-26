import { closeSync, createReadStream } from 'node:fs';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { NextRequest } from 'next/server';
import { lookup } from 'mime-types';
import { getSession } from '@/lib/db/sessions';
import { FileAccessGrantRegistry } from '@/lib/file-access-grants';
import { consumePreviewRequestProof } from '@/lib/preview-credential-vault';
import { loadPreviewNativeBinding } from '@/lib/preview-native-loader';
import { SessionPreviewGrantService } from '@/lib/session-preview-grants';
import { PREVIEW_AUTH_HEADER } from '@/lib/preview-window-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Stream a session-scoped attachment without applying the preview-only size cap. */
export async function GET(request: NextRequest): Promise<Response> {
  let fd = -1;
  try {
    if (!consumePreviewRequestProof(request.headers.get(PREVIEW_AUTH_HEADER) ?? '', 'GET', request.url)) throw new Error('Unauthorized');
    const sessions = request.nextUrl.searchParams.getAll('session');
    const paths = request.nextUrl.searchParams.getAll('path');
    if (sessions.length !== 1 || paths.length !== 1 || !sessions[0] || !paths[0]) throw new Error('Invalid request');
    const [session, filePath] = [sessions[0], paths[0]];
    const registry = new FileAccessGrantRegistry();
    const grants = new SessionPreviewGrantService(registry, getSession, loadPreviewNativeBinding());
    const token = await grants.issue(session, filePath);
    try {
      const grant = await grants.resolve(token, session);
      if (!grant?.rootIdentity) throw new Error('Scope unavailable');
      const resolved = await realpath(filePath);
      const relative = path.relative(grant.root, resolved);
      if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('Outside scope');
      fd = loadPreviewNativeBinding().openScoped(grant.root, relative, grant.rootIdentity.device, grant.rootIdentity.inode);
      if (!await grants.resolve(token, session)) throw new Error('Scope unavailable');
      const stream = createReadStream('', { fd, autoClose: true });
      fd = -1; // The stream owns the descriptor from here, including failed setup.
      try {
        return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
          headers: {
            'Content-Type': lookup(resolved) || 'application/octet-stream',
            'Content-Disposition': 'attachment',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      } catch (error) {
        stream.destroy();
        throw error;
      }
    } finally {
      registry.revoke(token);
    }
  } catch {
    return new Response('Attachment unavailable', { status: 403, headers: { 'Cache-Control': 'no-store' } });
  } finally {
    if (fd >= 0) closeSync(fd);
  }
}
