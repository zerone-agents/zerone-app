import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { FileAccessGrantRegistry } from './file-access-grants';
import { PreviewReadChangedError, readVersionedScopedPreviewFile, type ScopedFileOpener } from './preview-posix-read';
import { SessionPreviewGrantService, type StoredSession } from './session-preview-grants';
import { preflightPreviewSource } from './preview-source-preflight';
import { isTextFile } from './files';

export class PreviewFormatError extends Error {}

/** Internal read pipeline; the caller supplies the request-proof and session authorization checks. */
export class SessionPreviewReader {
  private readonly grants: SessionPreviewGrantService;
  private readonly registry = new FileAccessGrantRegistry();

  constructor(
    private readonly authenticate: (proof: string, method: 'GET', requestUrl: string) => boolean,
    lookupAuthorizedSession: (id: string) => StoredSession | undefined,
    private readonly opener: ScopedFileOpener,
  ) {
    this.grants = new SessionPreviewGrantService(this.registry, lookupAuthorizedSession, opener);
  }

  async read(proof: string, requestUrl: string): Promise<Buffer> {
    return (await this.readVersioned(proof, requestUrl)).content;
  }

  async readVersioned(proof: string, requestUrl: string): Promise<{ content: Buffer; version: string }> {
    if (!this.authenticate(proof, 'GET', requestUrl)) throw new Error('Preview authentication failed');
    const request = new URL(requestUrl);
    const sessions = request.searchParams.getAll('session');
    const paths = request.searchParams.getAll('path');
    const modes = request.searchParams.getAll('mode');
    if (request.pathname !== '/api/files/secure-preview' || sessions.length !== 1 || paths.length !== 1 || !sessions[0] || !paths[0] || modes.length > 1 || (modes.length === 1 && modes[0] !== 'edit')) {
      throw new Error('Invalid preview request parameters');
    }
    const [sessionId] = sessions;
    const [requestedPath] = paths;
    const editing = modes[0] === 'edit';
    if (editing && !isTextFile(requestedPath)) throw new Error('File is not editable text');
    const token = await this.grants.issue(sessionId, requestedPath);
    try {
      const grant = await this.grants.resolve(token, sessionId);
      if (!grant?.rootIdentity) throw new Error('Preview session scope is no longer valid');
      const resolved = await realpath(requestedPath);
      const relative = path.relative(grant.root, resolved);
      if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        throw new Error('File is outside the session scope');
      }
      let data: { content: Buffer; version: string };
      try {
        data = await readVersionedScopedPreviewFile(this.opener, grant.root, relative, grant.rootIdentity.device, grant.rootIdentity.inode, { allowLarge: editing });
      } catch (error) {
        if (error instanceof PreviewReadChangedError && !await this.grants.resolve(token, sessionId)) throw new Error('Preview session scope is no longer valid');
        throw error;
      }
      if (editing) {
        if (data.content.includes(0)) throw new Error('File is not editable text');
        new TextDecoder('utf-8', { fatal: true }).decode(data.content);
      } else {
        try { await preflightPreviewSource(path.basename(requestedPath), data.content); }
        catch {
          if (!await this.grants.resolve(token, sessionId)) throw new Error('Preview session scope is no longer valid');
          throw new PreviewFormatError('Unsupported or unsafe preview format');
        }
      }
      if (!await this.grants.resolve(token, sessionId)) throw new Error('Preview session scope is no longer valid');
      return data;
    } finally {
      this.registry.revoke(token);
    }
  }
}
