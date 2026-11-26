import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { FileAccessGrantRegistry, type RootIdentity } from './file-access-grants';
import { scopedIo } from './preview-scoped-io';
import type { ScopedFileOpener } from './preview-posix-read';

export interface StoredSession {
  id: string;
  working_directory: string;
  workspace_directory: string;
}

/** Resolve an existing file, or its real parent when the final entry was removed. */
export async function resolvePreviewTarget(filePath: string, allowMissing: boolean): Promise<string> {
  try {
    return await realpath(filePath);
  } catch (error) {
    if (!allowMissing || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const parent = await realpath(path.dirname(filePath));
    return path.join(parent, path.basename(filePath));
  }
}

/** Caller must authenticate the requesting window before invoking this service.
 * This scope selection does not eliminate symlink replacement races at read time.
 */
export class SessionPreviewGrantService {
  constructor(
    private readonly registry: FileAccessGrantRegistry,
    private readonly lookup: (id: string) => StoredSession | undefined,
    private readonly opener?: ScopedFileOpener & { openRootHandle?: (root: string) => number },
  ) {}

  async issue(sessionId: string, filePath: string, allowMissing = false): Promise<string> {
    const session = this.lookup(sessionId);
    if (!session || session.id !== sessionId) throw new Error('Session not found');
    if (!path.isAbsolute(filePath)) throw new Error('File is outside the session scope');
    const file = await resolvePreviewTarget(filePath, allowMissing);
    const roots = await this.roots(session);
    const root = roots.find(candidate => {
      const relative = path.relative(candidate, file);
      return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    });
    if (!root) throw new Error('File is outside the session scope');
    const rootIdentity = await this.rootIdentity(root);
    return this.registry.issue({ root, sessionId, rootIdentity, ttlMs: 5 * 60 * 1000 });
  }

  async resolve(token: string, sessionId: string) {
    const grant = this.registry.resolve(token, sessionId);
    const session = this.lookup(sessionId);
    if (!grant) return undefined;
    if (!session || session.id !== sessionId) {
      this.registry.revoke(token);
      return undefined;
    }
    const roots = await this.roots(session);
    let identity: RootIdentity | undefined;
    try { identity = await this.rootIdentity(grant.root); } catch { /* Root is no longer accessible. */ }
    if (!roots.includes(grant.root) || !grant.rootIdentity || !identity || identity.device !== grant.rootIdentity.device || identity.inode !== grant.rootIdentity.inode) {
      this.registry.revoke(token);
      return undefined;
    }
    return this.registry.resolve(token, sessionId);
  }

  private async rootIdentity(root: string): Promise<RootIdentity> {
    if (process.platform === 'win32') {
      /* Windows anchors through the native binding: libuv >= 1.49 keeps its own
       * fd table, so the handle's identity must be queried by the module. */
      if (!this.opener || typeof this.opener.openRootHandle !== 'function') {
        throw new Error('Scoped preview binding is required to anchor session roots on Windows');
      }
      const fd = this.opener.openRootHandle(root);
      try {
        const info = scopedIo.fstatSync(fd);
        if (!info.isDirectory) throw new Error('Invalid session root');
        return { device: info.dev, inode: info.ino };
      } finally {
        scopedIo.closeSync(fd);
      }
    }
    if (typeof constants.O_DIRECTORY !== 'number' || typeof constants.O_NOFOLLOW !== 'number') {
      throw new Error('Safe directory handles are not supported on this platform');
    }
    const handle = await open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const info = await handle.stat({ bigint: true });
      if (!info.isDirectory()) throw new Error('Invalid session root');
      return { device: info.dev, inode: info.ino };
    } finally {
      await handle.close();
    }
  }

  private async roots(session: StoredSession): Promise<string[]> {
    const roots = await Promise.all([session.working_directory, session.workspace_directory].map(async root => {
      if (!root || !path.isAbsolute(root)) return undefined;
      try {
        const resolved = await realpath(root);
        return resolved === path.parse(resolved).root ? undefined : resolved;
      } catch {
        return undefined;
      }
    }));
    return roots.filter((root): root is string => !!root).sort((a, b) => b.length - a.length);
  }
}
