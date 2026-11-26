import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizePreviewSvg } from '../../lib/preview-safe-svg';

describe('safe SVG preview', () => {
  it('preserves common geometry, text, gradients and local references', () => {
    const output = sanitizePreviewSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><linearGradient id="grad"><stop offset="0" stop-color="#fff"/></linearGradient></defs><rect width="10" height="10" fill="url(#grad)"/><text x="1" y="2">Hi</text></svg>');
    assert.match(output, /viewBox="0 0 10 10"/);
    assert.match(output, /linearGradient/);
    assert.match(output, /fill="url\(#grad\)"/);
    assert.match(output, />Hi<\/text>/);
  });
  it('drops executable content, external references, CSS and unsafe namespaces', () => {
    const input = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><script>alert(1)</script><foreignObject><p>bad</p></foreignObject><image href="https://example.com/x"/><rect onclick="bad()" style="fill:url(https://example.com/x)" fill="url(https://example.com/x)" xlink:href="file:///secret"/><path fill="url(#safe)" d="M0 0L1 1"/></svg>';
    const output = sanitizePreviewSvg(input);
    assert.doesNotMatch(output, /script|foreignObject|<image|onclick|style=|https:|file:|xlink:href/);
    assert.match(output, /fill="url\(#safe\)"/);
  });
  it('rejects DTDs, malformed documents and over-deep SVG trees', () => {
    assert.throws(() => sanitizePreviewSvg('<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg>&x;</svg>'));
    assert.throws(() => sanitizePreviewSvg('<svg><g></svg>'));
    assert.throws(() => sanitizePreviewSvg(`<svg>${'<g>'.repeat(65)}${'</g>'.repeat(65)}</svg>`));
  });
});
