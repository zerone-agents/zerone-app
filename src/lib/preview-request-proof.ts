import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const VALIDITY_MS = 5000;
const MAX_RECENT_PROOFS = 10000;

function signature(secret: string, timestamp: string, nonce: string, method: string, url: string, bodyDigest?: string): Buffer {
  const parsed = new URL(url);
  // NextRequest normalizes the IPv4 loopback host to localhost. Keep the port,
  // path and query bound while treating these two names as the same local origin.
  if (parsed.hostname === '127.0.0.1') parsed.hostname = 'localhost';
  const body = method === 'POST' ? `\n${bodyDigest}` : '';
  return createHmac('sha256', Buffer.from(secret, 'hex')).update(`${timestamp}\n${nonce}\n${method}\n${parsed.href}${body}`).digest();
}

/** Sign the exact body digest for writes, in addition to method and URL. */
export function createPreviewRequestProof(secret: string, method: string, url: string, now = Date.now(), bodyDigest?: string): string {
  if (!/^[0-9a-f]{64}$/i.test(secret) || !isValidProofMethod(method, bodyDigest) || !Number.isSafeInteger(now) || now < 0) throw new Error('Invalid preview proof input');
  const timestamp = String(now);
  const nonce = randomBytes(16).toString('hex');
  return `${timestamp}.${nonce}.${signature(secret, timestamp, nonce, method, url, bodyDigest).toString('hex')}`;
}

function isValidProofMethod(method: string, bodyDigest?: string): boolean {
  return (method === 'GET' && bodyDigest === undefined) || (method === 'POST' && typeof bodyDigest === 'string' && /^[0-9a-f]{64}$/.test(bodyDigest));
}

/** File-backed and blob-backed uploads cannot be safely signed from the available bytes. */
export function hashPreviewUpload(parts: readonly { bytes?: Buffer; file?: string; blobUUID?: string }[] | undefined): string | undefined {
  if (!parts || parts.length === 0 || parts.some(part => !Buffer.isBuffer(part.bytes) || part.file || part.blobUUID)) return undefined;
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part.bytes!);
  return hash.digest('hex');
}

/** Retain only a digest between Electron's request and header events. */
export class PreviewUploadDigests {
  private readonly entries = new Map<number, { url: string; webContentsId: number; digest: string; expires: number }>();
  constructor(private readonly now: () => number = Date.now) {}

  record(id: number, url: string, webContentsId: number, parts: readonly { bytes?: Buffer; file?: string; blobUUID?: string }[] | undefined): void {
    const now = this.now();
    for (const [key, entry] of this.entries) if (entry.expires <= now) this.entries.delete(key);
    this.entries.delete(id);
    if (this.entries.size >= 128) return;
    const digest = hashPreviewUpload(parts);
    if (digest) this.entries.set(id, { url, webContentsId, digest, expires: now + 60_000 });
  }

  take(id: number, url: string, webContentsId: number | undefined, parts?: readonly { bytes?: Buffer; file?: string; blobUUID?: string }[]): string | undefined {
    const entry = this.entries.get(id);
    this.entries.delete(id);
    if (!entry || entry.expires <= this.now() || entry.url !== url || entry.webContentsId !== webContentsId) return undefined;
    if (parts !== undefined && hashPreviewUpload(parts) !== entry.digest) return undefined;
    return entry.digest;
  }
}

export class PreviewRequestProofVerifier {
  private readonly seen = new Map<string, number>();
  constructor(
    private readonly secret: string,
    private readonly now: () => number = Date.now,
    private readonly claim?: (nonce: string, expiresAt: number, now: number) => boolean,
  ) {}

  consume(proof: string | undefined, method: string, url: string, bodyDigest?: string): boolean {
    if (!proof || !/^[0-9a-f]{64}$/i.test(this.secret) || !isValidProofMethod(method, bodyDigest)) return false;
    const match = /^(\d{1,16})\.([0-9a-f]{32})\.([0-9a-f]{64})$/i.exec(proof);
    if (!match) return false;
    const [, timestamp, nonce, supplied] = match;
    const issued = Number(timestamp);
    const now = this.now();
    if (!Number.isSafeInteger(issued) || !Number.isSafeInteger(now) || Math.abs(now - issued) > VALIDITY_MS) return false;
    let expected: Buffer;
    try { expected = signature(this.secret, timestamp, nonce, method, url, bodyDigest); } catch { return false; }
    if (!timingSafeEqual(expected, Buffer.from(supplied, 'hex'))) return false;
    if (this.claim) {
      try { return this.claim(nonce, issued + VALIDITY_MS, now); } catch { return false; }
    }
    for (const [key, expiry] of this.seen) if (expiry < now) this.seen.delete(key);
    if (this.seen.has(nonce) || this.seen.size >= MAX_RECENT_PROOFS) return false;
    this.seen.set(nonce, issued + VALIDITY_MS);
    return true;
  }
}
