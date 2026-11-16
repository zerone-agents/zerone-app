import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fetchRelativePreviewAsset, rasterPreviewMime, resolveRelativePreviewAsset } from '../../lib/preview-relative-assets';

describe('relative preview assets', () => {
  it('ignores a successful too-large status without treating it as an image', async () => {
    globalThis.fetch = (async () => new Response(null, { status: 200, headers: { 'x-preview-status': 'too-large' } })) as typeof fetch;
    assert.equal(await fetchRelativePreviewAsset('session', '/work/readme.md', 'large.png'), undefined);
  });
  const originalFetch = globalThis.fetch;
  after(() => { globalThis.fetch = originalFetch; });
  it('resolves local references without treating client paths as authorization', () => {
    assert.equal(resolveRelativePreviewAsset('/work/docs/readme.md', '../images/a%20b.png?cache=1'), '/work/images/a b.png');
    assert.equal(resolveRelativePreviewAsset('C:\\work\\docs\\readme.md', '../image.png'), 'C:\\work\\image.png');
    for (const value of ['https://example.com/a.png', '//example.com/a', '/etc/passwd', '%2Fetc%2Fpasswd', 'file:///etc/passwd', 'data:image/png,x', 'a\\b', '#anchor', '%00bad']) {
      assert.equal(resolveRelativePreviewAsset('/work/readme.md', value), undefined, value);
    }
  });
  it('accepts raster signatures but not SVG, HTML or mislabeled data', () => {
    assert.equal(rasterPreviewMime(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
    assert.equal(rasterPreviewMime(Uint8Array.from([0xff, 0xd8, 0xff])), 'image/jpeg');
    assert.equal(rasterPreviewMime(new TextEncoder().encode('<svg><script>bad</script></svg>')), undefined);
    assert.equal(rasterPreviewMime(new TextEncoder().encode('<html>bad</html>')), undefined);
  });
  it('fetches only through the authorized session endpoint and returns an inert raster data URL', async () => {
    let requested = '';
    globalThis.fetch = (async input => {
      requested = String(input);
      return new Response(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    }) as typeof fetch;
    const result = await fetchRelativePreviewAsset('session', '/work/docs/readme.md', '../a.png');
    assert.ok(result?.startsWith('data:image/png;base64,'));
    const url = new URL(requested, 'http://127.0.0.1');
    assert.equal(url.pathname, '/api/files/secure-preview');
    assert.equal(url.searchParams.get('session'), 'session');
    assert.equal(url.searchParams.get('path'), '/work/a.png');
    requested = '';
    assert.equal(await fetchRelativePreviewAsset('session', '/work/readme.md', 'https://example.com/a.png'), undefined);
    assert.equal(requested, '');
  });
  it('sanitizes authorized SVG assets before embedding them', async () => {
    globalThis.fetch = (async () => new Response('<svg xmlns="http://www.w3.org/2000/svg"><script>bad()</script><rect width="2" height="2" onclick="bad()"/></svg>')) as typeof fetch;
    const result = await fetchRelativePreviewAsset('session', '/work/readme.md', 'asset.svg');
    assert.ok(result?.startsWith('data:image/svg+xml;base64,'));
    if (!result) throw new Error('Expected sanitized SVG');
    const svg = Buffer.from(result.split(',')[1], 'base64').toString('utf8');
    assert.match(svg, /<rect/);
    assert.doesNotMatch(svg, /script|onclick/);
    globalThis.fetch = (async () => new Response('<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///secret">]><svg>&x;</svg>')) as typeof fetch;
    assert.equal(await fetchRelativePreviewAsset('session', '/work/readme.md', 'asset.svg'), undefined);
  });
  it('cancels an oversized asset stream before buffering the full response', async () => {
    let cancelled = false;
    const chunk = new Uint8Array(1024 * 1024);
    globalThis.fetch = (async () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(chunk); },
      cancel() { cancelled = true; },
    }))) as typeof fetch;
    assert.equal(await fetchRelativePreviewAsset('session', '/work/readme.md', 'large.png'), undefined);
    assert.equal(cancelled, true);
  });
  it('cancels the asset stream when its preview is aborted', async () => {
    let cancelled = false;
    const controller = new AbortController();
    globalThis.fetch = (async () => new Response(new ReadableStream<Uint8Array>({
      pull(stream) { stream.enqueue(new Uint8Array([1])); controller.abort(); },
      cancel() { cancelled = true; },
    }))) as typeof fetch;
    assert.equal(await fetchRelativePreviewAsset('session', '/work/readme.md', 'image.png', controller.signal), undefined);
    assert.equal(cancelled, true);
  });
});
