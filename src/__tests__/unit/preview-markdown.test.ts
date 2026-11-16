import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Marked } from 'marked';
import { preparePreviewMarkdown } from '../../lib/preview-markdown';

describe('safe Markdown preview preparation', () => {
  it('resolves relative images without changing fenced code and neutralizes raw HTML', async () => {
    const calls: string[] = [];
    const imageUrl = 'data:image/png;base64,iVBORw0KGgo=';
    const prepared = await preparePreviewMarkdown({
      sessionId: 'session', filePath: '/work/readme.md',
      text: '![local](./a.png) ![again][ref] ![remote](https://example.com/x.png)\n\n[ref]: ./a.png\n\n<script>alert(1)</script>\n\n```md\n![code](a.png)\n```',
      fetchAsset: async (_session, _file, reference) => { calls.push(reference); return reference === './a.png' ? imageUrl : undefined; },
    });
    assert.deepEqual(calls, ['./a.png', 'https://example.com/x.png']);
    assert.equal((prepared.html.match(/<img /g) ?? []).length, 2);
    assert.match(prepared.html, /&lt;script&gt;/);
    assert.doesNotMatch(prepared.html, /<script>/);
    assert.match(prepared.html, /!\[code\]\(a\.png\)/);
    assert.doesNotMatch(prepared.html, /src="https:\/\//);
    const secondPass = new Marked().parse(prepared.html, { async: false });
    assert.doesNotMatch(secondPass, /<script>/);
    assert.match(secondPass, /src="data:image\/png;base64,/);
    prepared.dispose();
  });
  it('bounds image requests and marks relative links for scoped navigation', async () => {
    let calls = 0;
    const text = Array.from({ length: 25 }, (_, index) => `![a](image${index}.png)`).join(' ') + ' [local](../secret) [web](https://example.com)';
    const prepared = await preparePreviewMarkdown({
      sessionId: 'session', filePath: '/work/readme.md', text,
      fetchAsset: async () => { calls++; return undefined; },
    });
    assert.equal(calls, 20);
    assert.doesNotMatch(prepared.html, /href="\.\.\/secret"/);
    assert.match(prepared.html, /data-preview-relative="\.\.\/secret"/);
    assert.match(prepared.html, /href="https:\/\/example\.com"/);
    const secondPass = new Marked().parse(prepared.html, { async: false });
    assert.match(secondPass, /data-preview-relative="\.\.\/secret"/);
    prepared.dispose();
  });
  it('does not create local navigation for absolute paths or URL schemes', async () => {
    const prepared = await preparePreviewMarkdown({ sessionId: 'session', filePath: '/work/readme.md',
      text: '[absolute](/etc/passwd) [script](javascript:alert(1)) [encoded](%68%74%74%70%3A%2F%2Fexample.com)' });
    assert.doesNotMatch(prepared.html, /data-preview-relative=/);
    assert.doesNotMatch(prepared.html, /href="(?:javascript:|\/etc\/)/);
    prepared.dispose();
  });
  it('renders inline and display math without interpreting code as math', async () => {
    const prepared = await preparePreviewMarkdown({ sessionId: 'session', filePath: '/work/readme.md',
      text: 'Inline $x^2$ and `code $x$`.\n\n$$\nE = mc^2\n$$\n\n```\n$x$\n```' });
    assert.match(prepared.html, /class="katex"/);
    assert.match(prepared.html, /class="katex-display"/);
    assert.match(prepared.html, /code \$x\$/);
    assert.match(prepared.html, /\$x\$/);
    const secondPass = new Marked().parse(prepared.html, { async: false });
    assert.match(secondPass, /class="katex-display"/);
    prepared.dispose();
  });
  it('renders frontmatter as escaped metadata while preserving the Markdown body', async () => {
    const prepared = await preparePreviewMarkdown({ sessionId: 'session', filePath: '/work/readme.md',
      text: '---\ntitle: <img src=x onerror=alert(1)>\nstatus: ready\n---\n\n# Heading' });
    assert.match(prepared.html, /<table>/);
    assert.match(prepared.html, /<td>title<\/td>/);
    assert.match(prepared.html, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(prepared.html, /<h1>Heading<\/h1>/);
    assert.doesNotMatch(prepared.html, /<img src=x/);
    assert.doesNotMatch(new Marked().parse(prepared.html, { async: false }), /<img src=x/);
    prepared.dispose();
  });
  it('bounds math expansion and does not trust LaTeX links', async () => {
    const prepared = await preparePreviewMarkdown({ sessionId: 'session', filePath: '/work/readme.md',
      text: `$\\href{javascript:alert(1)}{bad}$ ${Array.from({ length: 500 }, () => '$x$').join(' ')}` });
    assert.equal((prepared.html.match(/class="katex"/g) ?? []).length, 500);
    assert.doesNotMatch(prepared.html, /href="javascript:/);
    prepared.dispose();
  });
  it('bounds repeated embedding even when all images share one reference', async () => {
    let calls = 0;
    const text = Array.from({ length: 50 }, () => '![a](image.png)').join(' ');
    const prepared = await preparePreviewMarkdown({
      sessionId: 'session', filePath: '/work/readme.md', text,
      fetchAsset: async () => { calls++; return 'data:image/png;base64,iVBORw0KGgo='; },
    });
    assert.equal(calls, 1);
    assert.equal((prepared.html.match(/<img /g) ?? []).length, 20);
    prepared.dispose();
  });
  it('preserves safe HTML formatting and resolves HTML images without preserving dangerous attributes', async () => {
    const references: string[] = [];
    const prepared = await preparePreviewMarkdown({
      sessionId: 'session', filePath: '/work/readme.md',
      text: 'Before <strong onclick="bad()">bold</strong> <img src="a&amp;b.png" onerror="bad()" alt="ok">\n\n<div>\n<img src="local.png">\n</div>\n\n<script><img src="hidden.png"></script>',
      fetchAsset: async (_session, _file, reference) => { references.push(reference); return 'data:image/png;base64,iVBORw0KGgo='; },
    });
    assert.deepEqual(references, ['a&b.png', 'local.png']);
    assert.match(prepared.html, /<strong>bold<\/strong>/);
    assert.equal((prepared.html.match(/<img /g) ?? []).length, 2);
    assert.doesNotMatch(prepared.html, /onclick=|onerror=/);
    assert.doesNotMatch(prepared.html, /<script>/);
    prepared.dispose();
  });
});
