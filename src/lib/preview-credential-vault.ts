import { verifyPreviewCredential } from './preview-window-auth';
import { PreviewRequestProofVerifier } from './preview-request-proof';
import { createHash } from 'node:crypto';
import { getDb } from './db/connection';
import { SqlitePreviewProofStore } from './preview-proof-replay-store';

const proofSlot = Symbol.for('zerone.preview.proof-verifier.v1');
type CredentialGlobal = typeof globalThis & { [proofSlot]?: PreviewRequestProofVerifier | null };

/** Capture once before the server accepts requests, then remove it from inherited environment. */
export function initializePreviewCredential(): void {
  const environmentValue = process.env.ZERONE_PREVIEW_REQUEST_CREDENTIAL;
  delete process.env.ZERONE_PREVIEW_REQUEST_CREDENTIAL;
  const target = globalThis as CredentialGlobal;
  if (Object.prototype.hasOwnProperty.call(target, proofSlot)) return;
  const value = environmentValue && verifyPreviewCredential(environmentValue, environmentValue) ? environmentValue : null;
  const scope = value ? createHash('sha256').update(Buffer.from(value, 'hex')).digest('hex') : '';
  let store: SqlitePreviewProofStore | undefined;
  const verifier = value ? new PreviewRequestProofVerifier(value, Date.now, (nonce, expiresAt, now) => {
    store ??= new SqlitePreviewProofStore(getDb(), scope);
    return store.claim(nonce, expiresAt, now);
  }) : null;
  Object.defineProperty(target, proofSlot, { value: verifier, configurable: false, enumerable: false, writable: false });
}

export function consumePreviewRequestProof(proof: string | undefined, method: string, url: string, bodyDigest?: string): boolean {
  return (globalThis as CredentialGlobal)[proofSlot]?.consume(proof, method, url, bodyDigest) ?? false;
}
