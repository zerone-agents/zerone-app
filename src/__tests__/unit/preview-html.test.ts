import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { preparePreviewHtml } from '../../lib/preview-html';

describe('sandboxed HTML preview', () => {
  it('keeps fragment links inside the srcdoc document', async () => {
    const prepared = await preparePreviewHtml({ sessionId: 's', filePath: '/work/a.html', text: '<a href="#section-3">Go</a><h2 id="section-3">Section</h2>' });
    assert.match(prepared.html, /href="about:srcdoc#section-3"/);
    prepared.dispose();
  });
  it('preserves safe variables, sidebar layout and responsive rules without network CSS', async () => {
    const prepared = await preparePreviewHtml({ sessionId: 's', filePath: '/work/a.html', text: '<style>:root{--ink:#123}.layout{display:grid;grid-template-columns:220px 1fr}aside{position:sticky;top:20px;color:var(--ink);background:url(https://evil.test/x)}@media(max-width:780px){.layout{display:block}aside{position:static}}</style><div class="layout"><aside>Menu</aside></div>' });
    assert.match(prepared.html, /--ink:#123/);
    assert.match(prepared.html, /position:sticky/);
    assert.match(prepared.html, /@media\(max-width:780px\)/);
    assert.match(prepared.html, /<aside>Menu<\/aside>/);
    assert.doesNotMatch(prepared.html, /evil\.test|url\(/);
    prepared.dispose();
  });
  it('preserves safe stylesheet rules alongside CSS comments', async () => {
    const prepared = await preparePreviewHtml({ sessionId: 's', filePath: '/work/a.html', text: '<style>/* theme */ h1 { color: red }</style><h1>Title</h1>' });
    assert.match(prepared.html, /<style>h1\{color:red\}<\/style>/);
    prepared.dispose();
  });
  it('keeps safe layout and scoped images while dropping scripts, navigation and remote resources', async () => {
    const references: string[] = [];
    const prepared = await preparePreviewHtml({
      sessionId: 'session', filePath: '/work/index.html',
      text: '<html><head><meta http-equiv="refresh" content="0;url=https://evil.test"><style>h1 { color: red; background-image: url(https://evil.test/a) }</style></head><body><h1 style="color:blue;background:url(https://evil.test/x)" onclick="bad()">Title</h1><script>bad()</script><iframe src="https://evil.test"></iframe><img src="assets/a.png" onerror="bad()" alt="A"><a href="https://evil.test">link</a></body></html>',
      fetchAsset: async (_session, _file, reference) => { references.push(reference); return 'data:image/png;base64,iVBORw0KGgo='; },
    });
    assert.deepEqual(references, ['assets/a.png']);
    assert.match(prepared.html, /Content-Security-Policy/);
    assert.match(prepared.html, /<h1 style="color:blue">Title<\/h1>/);
    assert.match(prepared.html, /<style>h1\{color:red\}<\/style>/);
    assert.match(prepared.html, /<img src="data:image\/png;base64,/);
    assert.doesNotMatch(prepared.html, /<script|<iframe|onclick|onerror|http-equiv="refresh"|https:\/\/evil\.test/i);
    prepared.dispose();
  });
  it('rejects excessive nesting rather than building an unbounded document', async () => {
    await assert.rejects(preparePreviewHtml({ sessionId: 's', filePath: '/work/a.html', text: '<div>'.repeat(110) + '</div>'.repeat(110) }), /complexity/i);
  });
});
