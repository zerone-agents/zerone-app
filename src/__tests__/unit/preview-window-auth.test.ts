import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { consumeDesktopPreviewCredential, isTrustedPreviewRequest, preparePreviewHeaders, verifyPreviewCredential } from '../../lib/preview-window-auth';

const base = {
  requestUrl: 'http://127.0.0.1:3190/api/files/secure-preview',
  method: 'GET',
  frameUrl: 'http://127.0.0.1:3190/chat/one',
  requestWebContentsId: 7,
  trustedWebContentsIds: [7, 8],
  isMainFrame: true,
  authenticated: true,
  port: 3190,
};

describe('preview window authentication boundary', () => {
  it('accepts only a known window main frame on the exact local server and route', () => {
    assert.equal(isTrustedPreviewRequest(base), true);
    for (const update of [
      { requestWebContentsId: 9 }, { isMainFrame: false }, { authenticated: false }, { method: 'POST' }, { frameUrl: 'https://example.com/' },
      { frameUrl: 'http://127.0.0.1:3191/chat/one' },
      { frameUrl: 'http://127.0.0.1:3190/api/files/raw?path=malicious.html' },
      { frameUrl: 'http://127.0.0.1:3190/chat' },
      { requestUrl: 'http://127.0.0.1:3191/api/files/secure-preview' },
      { requestUrl: 'http://example.com:3190/api/files/secure-preview' },
      { requestUrl: 'http://127.0.0.1:3190/api/files/secure-preview-extra' },
    ]) assert.equal(isTrustedPreviewRequest({ ...base, ...update }), false);
    assert.equal(isTrustedPreviewRequest({ ...base, frameUrl: 'http://127.0.0.1:3190/preview?path=foo' }), true);
    assert.equal(isTrustedPreviewRequest({ ...base, requestUrl: 'http://127.0.0.1:3190/api/files/secure-attachment' }), true);
    assert.equal(isTrustedPreviewRequest({ ...base, method: 'POST', requestUrl: 'http://127.0.0.1:3190/api/files/secure-preview-save' }), true);
    assert.equal(isTrustedPreviewRequest({ ...base, method: 'GET', requestUrl: 'http://127.0.0.1:3190/api/files/secure-preview-save' }), false);
    assert.equal(isTrustedPreviewRequest({ ...base, method: 'POST', requestUrl: 'http://127.0.0.1:3190/api/files/write' }), false);
  });
  it('strips credentials on redirects or untrusted requests, ignoring header casing', () => {
    const headers = { 'X-Zerone-Preview-Credential': 'injected', 'X-Zerone-Preview-Body-Digest': 'forged', Accept: 'text/plain' };
    assert.deepEqual(preparePreviewHeaders(headers, false, 'secret'), { Accept: 'text/plain' });
    assert.deepEqual(preparePreviewHeaders(headers, true, 'secret'), { Accept: 'text/plain', 'x-zerone-preview-credential': 'secret' });
    assert.deepEqual(preparePreviewHeaders(headers, true, 'secret', 'a'.repeat(64)), { Accept: 'text/plain', 'x-zerone-preview-credential': 'secret', 'x-zerone-preview-body-digest': 'a'.repeat(64) });
    assert.equal(headers['X-Zerone-Preview-Credential'], 'injected');
  });
  it('fails closed without a strong configured secret or matching header', () => {
    const secret = 'a'.repeat(64);
    assert.equal(verifyPreviewCredential(secret, secret), true);
    assert.equal(verifyPreviewCredential(undefined, secret), false);
    assert.equal(verifyPreviewCredential('short', 'short'), false);
    assert.equal(verifyPreviewCredential(secret, 'b'.repeat(64)), false);
    assert.equal(verifyPreviewCredential(secret, undefined), false);
  });
  it('shares the launcher credential in development and removes it from the main process environment', () => {
    const secret = 'a'.repeat(64);
    const env = { ZERONE_PREVIEW_REQUEST_CREDENTIAL: secret };
    assert.equal(consumeDesktopPreviewCredential(env, false, () => 'b'.repeat(64)), secret);
    assert.equal(env.ZERONE_PREVIEW_REQUEST_CREDENTIAL, undefined);
    const packaged = { ZERONE_PREVIEW_REQUEST_CREDENTIAL: secret };
    assert.equal(consumeDesktopPreviewCredential(packaged, true, () => 'b'.repeat(64)), 'b'.repeat(64));
    assert.equal(packaged.ZERONE_PREVIEW_REQUEST_CREDENTIAL, undefined);
    assert.equal(consumeDesktopPreviewCredential({ ZERONE_PREVIEW_REQUEST_CREDENTIAL: 'bad' }, false, () => 'c'.repeat(64)), 'c'.repeat(64));
  });
});
