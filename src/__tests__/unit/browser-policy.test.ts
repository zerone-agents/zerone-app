import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isBrowserNavigationAllowed, isBrowserRequestAllowed } from '../../../electron/browser-policy';
import { MAX_BROWSER_URL_LENGTH, normalizeBrowserUrl } from '../../lib/workspace/browser-url';

const ports = [3000, 3001];

describe('workspace browser address bar', () => {
  it('keeps paths, queries, fragments and explicit protocols', () => {
    assert.equal(normalizeBrowserUrl(' Example.COM:8443/a b?q=1#top '), 'https://example.com:8443/a%20b?q=1#top');
    assert.equal(normalizeBrowserUrl('例子.测试'), 'https://xn--fsqu00a.xn--0zwm56d/');
    assert.equal(normalizeBrowserUrl('http://example.org/@me'), 'http://example.org/@me');
    assert.equal(normalizeBrowserUrl('HTTPS://localhost:5173'), 'https://localhost:5173/');
    assert.equal(normalizeBrowserUrl('https://intranet/'), 'https://intranet/');
  });

  it('defaults loopback development sites to HTTP without losing the port', () => {
    for (const host of ['localhost', '127.0.0.1', '[::1]', 'dev.localhost']) {
      assert.equal(normalizeBrowserUrl(`${host}:5173/about`), `http://${host}:5173/about`);
    }
    assert.equal(normalizeBrowserUrl('localhost:443'), 'http://localhost:443/');
    assert.equal(normalizeBrowserUrl('localhost/foo'), 'http://localhost/foo');
    assert.equal(normalizeBrowserUrl('localhost.example.com'), 'https://localhost.example.com/');
  });

  it('rejects plain text, invalid hosts and ambiguous URLs instead of searching', () => {
    for (const input of [
      '', ' ', '12345', 'how to test', 'hello', '查资料', 'example..org', 'localhost:65536',
      '//example.com', 'http:', 'https:///example.com', 'https:example.com', 'https://host:', 'http://.', '.localhost',
      'https://host:0', 'file:///tmp/index.html', 'blob:https://example.com/id', 'javascript:alert(1)',
      'mailto:user@example.com', 'data:text/html,hi', 'ftp://example.org', 'ws://localhost',
      'user:pass@example.org', 'http://@example.com/', 'https://user:pass@example.org/',
      'https://example.org\\foo', 'https://exa\nmple.com',
    ]) {
      assert.equal(normalizeBrowserUrl(input), null, input);
      assert.equal(isBrowserNavigationAllowed(input, ports), false, input);
    }
  });

  it('limits the entered and encoded address length at both boundaries', () => {
    const base = 'https://example.com/';
    const exact = base.padEnd(MAX_BROWSER_URL_LENGTH, 'x');
    assert.equal(normalizeBrowserUrl(exact), exact);
    assert.equal(isBrowserNavigationAllowed(exact, ports), true);
    for (const input of [exact + 'x', base + '文'.repeat(1000)]) {
      assert.equal(normalizeBrowserUrl(input), null);
      assert.equal(isBrowserNavigationAllowed(input, ports), false);
    }
  });
});

describe('workspace browser guest network policy', () => {
  it('reserves the application ports even across aliases and frames without a webContents', () => {
    for (const host of ['localhost', '127.1', 'localhost.', '[::1]', '[::ffff:127.0.0.1]', 'alias.example.org']) {
      const url = `http://${host}:3000/api`;
      assert.equal(isBrowserNavigationAllowed(url, ports), false, url);
      for (const resourceType of ['mainFrame', 'subFrame', 'xhr', 'image', 'script', 'other'] as const) {
        assert.equal(isBrowserRequestAllowed({ url, resourceType }, ports), false, resourceType);
      }
      for (const protocol of ['ws', 'wss']) {
        assert.equal(isBrowserRequestAllowed({ url: `${protocol}://${host}:3001`, resourceType: 'webSocket' }, ports), false);
      }
    }
    assert.equal(isBrowserNavigationAllowed('https://example.org', [443]), false);
    assert.equal(isBrowserRequestAllowed({ url: 'ws://localhost', resourceType: 'webSocket' }, [80]), false);
  });

  it('permits ordinary browsing, local previews and HMR but keeps active schemes out of navigation', () => {
    assert.equal(isBrowserNavigationAllowed('localhost:5173', ports), false);
    assert.equal(isBrowserNavigationAllowed('http://localhost:5173', ports), true);
    assert.equal(isBrowserNavigationAllowed('https://example.org', ports), true);
    assert.equal(isBrowserRequestAllowed({ url: 'ws://localhost:5173', resourceType: 'webSocket' }, ports), true);
    assert.equal(isBrowserRequestAllowed({ url: 'https://cdn.example.org/app.js', resourceType: 'script' }, ports), true);
    for (const url of ['file:///tmp/page', 'javascript:alert(1)', 'zerone://login', 'https://user:pass@example.org/', 'invalid']) {
      assert.equal(isBrowserRequestAllowed({ url, resourceType: 'subFrame' }, ports), false, url);
    }
    for (const url of ['blob:https://example.com/id', 'data:image/png;base64,AAA', 'about:blank']) {
      assert.equal(isBrowserRequestAllowed({ url, resourceType: 'mainFrame' }, ports), false, url);
      assert.equal(isBrowserRequestAllowed({ url, resourceType: 'other' }, ports), true, url);
    }
  });
});
