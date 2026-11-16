import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createPreviewRequestProof, hashPreviewUpload, PreviewRequestProofVerifier, PreviewUploadDigests } from '../../lib/preview-request-proof';

describe('preview request proofs', () => {
  const secret = 'a'.repeat(64);
  const url = 'http://127.0.0.1:3190/api/files/secure-preview?session=one&path=%2Fwork%2Fa';
  const now = 1_800_000_000_000;
  it('accepts a signed request once and rejects replay', () => {
    const proof = createPreviewRequestProof(secret, 'GET', url, now);
    const verifier = new PreviewRequestProofVerifier(secret, () => now);
    assert.equal(verifier.consume(proof, 'GET', url), true);
    assert.equal(verifier.consume(proof, 'GET', url), false);
  });
  it('binds the proof to the method, path, query, secret and short lifetime', () => {
    const proof = createPreviewRequestProof(secret, 'GET', url, now);
    assert.equal(new PreviewRequestProofVerifier(secret, () => now).consume(proof, 'POST', url), false);
    assert.equal(new PreviewRequestProofVerifier(secret, () => now).consume(proof, 'GET', url + 'x'), false);
    assert.equal(new PreviewRequestProofVerifier('b'.repeat(64), () => now).consume(proof, 'GET', url), false);
    assert.equal(new PreviewRequestProofVerifier(secret, () => now + 5001).consume(proof, 'GET', url), false);
    assert.equal(new PreviewRequestProofVerifier(secret, () => now - 5001).consume(proof, 'GET', url), false);
    assert.equal(new PreviewRequestProofVerifier(secret, () => now).consume('invalid', 'GET', url), false);
    assert.equal(new PreviewRequestProofVerifier(secret, () => now, () => { throw new Error('storage unavailable'); }).consume(proof, 'GET', url), false);
  });
  it('handles Next loopback normalization without accepting a different port or host', () => {
    const proof = createPreviewRequestProof(secret, 'GET', url, now);
    assert.equal(new PreviewRequestProofVerifier(secret, () => now).consume(proof, 'GET', url.replace('127.0.0.1', 'localhost')), true);
    assert.equal(new PreviewRequestProofVerifier(secret, () => now).consume(proof, 'GET', url.replace('3190', '3191')), false);
    assert.equal(new PreviewRequestProofVerifier(secret, () => now).consume(proof, 'GET', url.replace('127.0.0.1', 'example.com')), false);
    assert.equal(new PreviewRequestProofVerifier(secret, () => now).consume(proof, 'GET', 'invalid'), false);
  });
  it('binds write proofs to the exact upload bytes and rejects unavailable upload data', () => {
    const hash = hashPreviewUpload([{ bytes: Buffer.from('draft') }]);
    const other = hashPreviewUpload([{ bytes: Buffer.from('changed') }]);
    assert.ok(hash);
    assert.equal(hashPreviewUpload([{ bytes: Buffer.from('dr') }, { bytes: Buffer.from('aft') }]), hash);
    const proof = createPreviewRequestProof(secret, 'POST', url, now, hash);
    assert.equal(new PreviewRequestProofVerifier(secret, () => now).consume(proof, 'POST', url, hash), true);
    assert.equal(new PreviewRequestProofVerifier(secret, () => now).consume(proof, 'POST', url, other), false);
    assert.equal(new PreviewRequestProofVerifier(secret, () => now).consume(proof, 'POST', url), false);
    assert.equal(hashPreviewUpload([{ bytes: Buffer.from('draft'), file: '/tmp/file' }]), undefined);
    assert.equal(hashPreviewUpload([{ bytes: Buffer.from('draft'), blobUUID: 'blob' }]), undefined);
    assert.equal(hashPreviewUpload(undefined), undefined);
  });
  it('bridges optional header-event upload data without trusting changed requests', () => {
    let clock = now;
    const pending = new PreviewUploadDigests(() => clock);
    const parts = [{ bytes: Buffer.from('draft') }];
    const expected = hashPreviewUpload(parts);
    pending.record(1, url, 12, parts);
    assert.equal(pending.take(1, url, 12), expected);
    assert.equal(pending.take(1, url, 12), undefined);
    pending.record(2, url, 12, parts);
    assert.equal(pending.take(2, url + 'x', 12), undefined);
    pending.record(3, url, 12, parts);
    assert.equal(pending.take(3, url, 13), undefined);
    pending.record(4, url, 12, parts);
    assert.equal(pending.take(4, url, 12, [{ bytes: Buffer.from('changed') }]), undefined);
    pending.record(5, url, 12, [{ file: '/tmp/private' }]);
    assert.equal(pending.take(5, url, 12), undefined);
    pending.record(6, url, 12, parts);
    clock += 60_000;
    assert.equal(pending.take(6, url, 12), undefined);
  });
});
