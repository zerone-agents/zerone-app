import { createHash } from 'node:crypto';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { getSession } from '@/lib/db/sessions';
import { FileAccessGrantRegistry } from '@/lib/file-access-grants';
import { consumePreviewRequestProof } from '@/lib/preview-credential-vault';
import { loadPreviewNativeBinding } from '@/lib/preview-native-loader';
import { PreviewStreamPreservationError, saveScopedVersionedFile } from '@/lib/scoped-version-save';
import { resolvePreviewTarget, SessionPreviewGrantService } from '@/lib/session-preview-grants';
import { PREVIEW_AUTH_HEADER, PREVIEW_BODY_DIGEST_HEADER } from '@/lib/preview-window-auth';
import { PreviewSaveBusyError, PreviewSaveSpaceError, withPreviewSaveStream } from '@/lib/preview-save-stream';
import { isTextFile } from '@/lib/files';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// JSON escaping can expand a 10 MiB text file substantially.
const MAX_REQUEST_BYTES = 64 * 1024 * 1024;
class SaveRequestLimitError extends Error {}

async function readBoundedBody(request: NextRequest): Promise<{ text: string; digest: string }> {
  if (!request.body) throw new Error('Missing request body');
  const reader = request.body.getReader();
  const chunks: string[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const hash = createHash('sha256');
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_REQUEST_BYTES) {
        await reader.cancel().catch(() => {});
        throw new SaveRequestLimitError('Request body too large');
      }
      hash.update(value);
      chunks.push(decoder.decode(value, { stream: true }));
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  chunks.push(decoder.decode());
  return { text: chunks.join(''), digest: hash.digest('hex') };
}

export async function POST(request: NextRequest): Promise<Response> {
  try {
    const claimedDigest = request.headers.get(PREVIEW_BODY_DIGEST_HEADER) ?? '';
    if (!consumePreviewRequestProof(request.headers.get(PREVIEW_AUTH_HEADER) ?? '', 'POST', request.url, claimedDigest)) {
      await request.body?.cancel().catch(() => {});
      return Response.json({ error: 'Preview unavailable' }, { status: 403 });
    }
    const query = request.nextUrl.searchParams;
    if (query.has('stream')) {
      const streams = query.getAll('stream'), sessions = query.getAll('session'), paths = query.getAll('path'), versions = query.getAll('version');
      if (streams.length !== 1 || streams[0] !== '1' || sessions.length !== 1 || !sessions[0] || paths.length !== 1 || !path.isAbsolute(paths[0]) || !isTextFile(paths[0]) || versions.length !== 1 || !/^[0-9a-f]{64}$/.test(versions[0]) || !request.body) {
        await request.body?.cancel().catch(() => {});
        return Response.json({ error: 'Invalid request' }, { status: 400 });
      }
      const registry = new FileAccessGrantRegistry();
      const grants = new SessionPreviewGrantService(registry, getSession, loadPreviewNativeBinding());
      const token = await grants.issue(sessions[0], paths[0], true);
      try {
        const grant = await grants.resolve(token, sessions[0]);
        if (!grant?.rootIdentity) throw new Error('Preview session scope is no longer valid');
        const resolved = await resolvePreviewTarget(paths[0], true);
        const relative = path.relative(grant.root, resolved);
        if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('Outside scope');
        const result = await withPreviewSaveStream(request.body, claimedDigest, content => saveScopedVersionedFile({
          native: loadPreviewNativeBinding(), root: grant.root, relative,
          rootDevice: grant.rootIdentity!.device, rootInode: grant.rootIdentity!.inode,
          expectedVersion: versions[0], content,
          scopeStillValid: async () => !!await grants.resolve(token, sessions[0]),
        }));
        return Response.json(result, { status: result.status === 'conflict' ? 409 : 200, headers: { 'Cache-Control': 'no-store' } });
      } finally { registry.revoke(token); }
    }
    const { text, digest } = await readBoundedBody(request);
    if (digest !== claimedDigest) {
      return Response.json({ error: 'Preview unavailable' }, { status: 403 });
    }
    const input: unknown = JSON.parse(text);
    if (!input || typeof input !== 'object') return Response.json({ error: 'Invalid request' }, { status: 400 });
    const { session, filePath, version, content } = input as Record<string, unknown>;
    if (typeof session !== 'string' || !session || typeof filePath !== 'string' || !path.isAbsolute(filePath) ||
        typeof version !== 'string' || !/^[0-9a-f]{64}$/.test(version) || typeof content !== 'string') {
      return Response.json({ error: 'Invalid request' }, { status: 400 });
    }
    const registry = new FileAccessGrantRegistry();
    const grants = new SessionPreviewGrantService(registry, getSession, loadPreviewNativeBinding());
    const token = await grants.issue(session, filePath, true);
    try {
      const grant = await grants.resolve(token, session);
      if (!grant?.rootIdentity) throw new Error('Preview session scope is no longer valid');
      const resolved = await resolvePreviewTarget(filePath, true);
      const relative = path.relative(grant.root, resolved);
      if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('Outside scope');
      const result = await saveScopedVersionedFile({
        native: loadPreviewNativeBinding(), root: grant.root, relative,
        rootDevice: grant.rootIdentity.device, rootInode: grant.rootIdentity.inode,
        expectedVersion: version, content: Buffer.from(content, 'utf8'),
        scopeStillValid: async () => !!await grants.resolve(token, session),
      });
      if (result.status === 'conflict') return Response.json(result, { status: 409, headers: { 'Cache-Control': 'no-store' } });
      return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
    } finally {
      registry.revoke(token);
    }
  } catch (error) {
    await request.body?.cancel().catch(() => {});
    if (error instanceof PreviewSaveBusyError) {
      return Response.json({ error: 'Too many save requests' }, { status: 429, headers: { 'Cache-Control': 'no-store' } });
    }
    if (error instanceof PreviewSaveSpaceError || (error as NodeJS.ErrnoException)?.code === 'ENOSPC') {
      return Response.json({ error: 'Insufficient storage' }, { status: 507, headers: { 'Cache-Control': 'no-store' } });
    }
    if (error instanceof SaveRequestLimitError) {
      return Response.json({ error: 'Save request too large' }, { status: 413, headers: { 'Cache-Control': 'no-store' } });
    }
    if (error instanceof PreviewStreamPreservationError) {
      return Response.json({ error: 'streams-not-preserved' }, { status: 422, headers: { 'Cache-Control': 'no-store' } });
    }
    return Response.json({ error: 'Preview unavailable' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
  }
}
