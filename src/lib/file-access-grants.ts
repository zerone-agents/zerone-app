import { randomBytes } from 'node:crypto';
import path from 'node:path';

export interface RootIdentity { device: bigint; inode: bigint }

interface Grant {
  root: string;
  sessionId: string;
  expiresAt: number;
  rootIdentity?: RootIdentity;
}

/** Internal capability registry. Issuance must only follow trusted server-side authorization. */
export class FileAccessGrantRegistry {
  private readonly grants = new Map<string, Grant>();

  constructor(private readonly now: () => number = Date.now) {}

  issue({ root, sessionId, ttlMs, rootIdentity }: { root: string; sessionId: string; ttlMs: number; rootIdentity?: RootIdentity }): string {
    if (!path.isAbsolute(root) || path.resolve(root) === path.parse(path.resolve(root)).root || !sessionId || !Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
      throw new Error('Invalid file access grant');
    }
    const token = randomBytes(32).toString('base64url');
    this.grants.set(token, { root: path.resolve(root), sessionId, expiresAt: this.now() + ttlMs, ...(rootIdentity && { rootIdentity: { ...rootIdentity } }) });
    return token;
  }

  resolve(token: string, sessionId?: string): Readonly<Grant> | undefined {
    const grant = this.grants.get(token);
    if (!grant) return undefined;
    if (grant.expiresAt <= this.now()) {
      this.grants.delete(token);
      return undefined;
    }
    if (sessionId !== undefined && grant.sessionId !== sessionId) return undefined;
    return { ...grant, ...(grant.rootIdentity && { rootIdentity: { ...grant.rootIdentity } }) };
  }

  revokeSession(sessionId: string): void {
    for (const [token, grant] of this.grants) {
      if (grant.sessionId === sessionId) this.grants.delete(token);
    }
  }

  revoke(token: string): void {
    this.grants.delete(token);
  }
}
