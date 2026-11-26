import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createPreviewPlugins, getOfflineOfficeOptions } from '../../lib/preview-plugins';
import type { PreviewContext } from '@open-file-viewer/core';

describe('viewer plugin integration', () => {
  it('maps the viewer root to the application theme', () => {
    const component = readFileSync('src/components/preview/OpenFileViewer.tsx', 'utf8');
    const css = readFileSync('src/components/preview/OpenFileViewer.module.css', 'utf8');
    assert.match(component, /styles\.viewer/);
    assert.match(css, /\.viewer:global\(\.ofv-root\)/);
    assert.match(css, /--ofv-bg:\s*var\(--background\)/);
    assert.match(css, /--ofv-text:\s*var\(--foreground\)/);
  });
  it('keeps upstream Mermaid rendering bounded, strict and sanitized', () => {
    // These security properties are supplied by the pinned viewer dependency.
    // Check them on upgrade as both Markdown and standalone diagrams use it.
    const require = createRequire(import.meta.url);
    const source = readFileSync(require.resolve('@open-file-viewer/core'), 'utf8');
    assert.match(source, /securityLevel:\s*["']strict["']/);
    assert.match(source, /MERMAID_MAX_TEXT_CHARS\s*=\s*5e4/);
    assert.match(source, /sanitize\(svg,\s*\{\s*USE_PROFILES:\s*\{\s*svg:\s*true/);
  });
  it('disables DOCX HTML alt chunks before the upstream renderer creates iframes', () => {
    assert.equal(getOfflineOfficeOptions('/vendor/pdfjs/').docx?.renderAltChunks, false);
  });
  it('selects the actual text plugin for md and mdx, and office for csv', async () => {
    for (const [name, expected] of [['README.md', 'text'], ['README.mdx', 'text'], ['data.csv', 'office'], ['index.html', 'html']] as const) {
      const extension = name.split('.').pop()!;
      const file = { name, extension, mimeType: '', source: new ArrayBuffer(0) };
      const matches = [];
      for (const plugin of createPreviewPlugins(name, '/vendor/pdfjs/')) {
        if (await plugin.match(file)) matches.push(plugin.name);
      }
      assert.equal(matches[0], expected, `${name}: ${matches.join(', ')}`);
      assert.equal(matches.at(-1), 'fallback');
    }
  });
  it('uses fallback rather than unsafe PSD or remotely loading PostScript paths', async () => {
    for (const [extension, mimeType] of [
      ['psd', 'image/vnd.adobe.photoshop'], ['psb', ''], ['ai', ''],
      ['eps', ''], ['ps', 'application/postscript'], ['', 'application/postscript'],
    ]) {
      const file = { name: `example.${extension}`, extension, mimeType, source: new ArrayBuffer(0) };
      const matches = [];
      for (const plugin of createPreviewPlugins(file.name, '/vendor/pdfjs/')) {
        if (await plugin.match(file)) matches.push(plugin.name);
      }
      assert.equal(matches[0], 'fallback', `${extension}/${mimeType}: ${matches.join(', ')}`);
    }
  });
  it('routes networked GIS and 3D formats to fallback while retaining local STL/PLY support', async () => {
    for (const [extension, mimeType] of [
      ['geojson', 'application/geo+json'], ['kml', ''], ['kmz', ''], ['gpx', ''], ['shp', ''],
      ['gltf', 'model/gltf+json'], ['glb', 'model/gltf-binary'], ['dae', ''], ['obj', ''], ['3mf', ''],
      ['', 'application/vnd.google-earth.kml+xml'], ['', 'model/gltf+json'],
    ]) {
      const file = { name: `example.${extension}`, extension, mimeType, source: new ArrayBuffer(0) };
      const matches = [];
      for (const plugin of createPreviewPlugins(file.name, '/vendor/pdfjs/')) if (await plugin.match(file)) matches.push(plugin.name);
      assert.equal(matches[0], 'fallback', `${extension}/${mimeType}: ${matches.join(', ')}`);
    }
    for (const extension of ['stl', 'ply']) {
      const file = { name: `example.${extension}`, extension, mimeType: '', source: new ArrayBuffer(0) };
      const matches = [];
      for (const plugin of createPreviewPlugins(file.name, '/vendor/pdfjs/')) if (await plugin.match(file)) matches.push(plugin.name);
      assert.equal(matches[0], 'model3d', `${extension}: ${matches.join(', ')}`);
    }
  });
  it('does not execute renderers that can load remote document or playlist resources', async () => {
    for (const [extension, mimeType] of [
      ['epub', 'application/epub+zip'], ['eml', 'message/rfc822'], ['msg', 'application/vnd.ms-outlook'],
      ['mbox', 'application/mbox'], ['', 'application/x-epub+zip'], ['doc', 'application/msword'], ['dot', ''],
      ['m3u8', 'application/vnd.apple.mpegurl'], ['', 'application/x-mpegurl'],
    ]) {
      const file = { name: `example.${extension}`, extension, mimeType, source: new ArrayBuffer(0) };
      const matches = [];
      for (const plugin of createPreviewPlugins(file.name, '/vendor/pdfjs/')) if (await plugin.match(file)) matches.push(plugin.name);
      assert.equal(matches[0], 'fallback', `${extension}/${mimeType}: ${matches.join(', ')}`);
    }
  });
  it('renders HTML only into a sandboxed iframe and removes it on disposal', async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const attributes: Record<string, string> = {};
    let removed = false;
    const frame = { title: '', referrerPolicy: '', style: { cssText: '' }, srcdoc: '', setAttribute: (name: string, value: string) => { attributes[name] = value; }, remove: () => { removed = true; } };
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => frame } });
    try {
      const plugin = createPreviewPlugins('index.html', '/vendor/pdfjs/', { sessionId: 'session', filePath: '/work/index.html' }).find(item => item.name === 'html');
      assert.ok(plugin);
      const viewport = { appendChild: (element: unknown) => assert.equal(element, frame) };
      const context = { file: { name: 'index.html', extension: 'html', mimeType: 'text/html', source: new Blob(['<h1>Title</h1><script>bad()</script>']) }, viewport } as unknown as PreviewContext;
      const instance = await plugin.render(context);
      assert.equal(attributes.sandbox, '');
      assert.equal(frame.referrerPolicy, 'no-referrer');
      assert.match(frame.srcdoc, /Content-Security-Policy/);
      assert.match(frame.srcdoc, /<h1>Title<\/h1>/);
      assert.doesNotMatch(frame.srcdoc, /<script>/);
      instance.destroy();
      assert.equal(removed, true);
    } finally {
      if (original) Object.defineProperty(globalThis, 'document', original); else Reflect.deleteProperty(globalThis, 'document');
    }
  });
  it('delegates unsupported files to the application fallback', async () => {
    let calls = 0;
    const plugin = createPreviewPlugins('example.unknown', '/vendor/pdfjs/', undefined, () => { calls++; }).find(item => item.name === 'fallback');
    assert.ok(plugin);
    const instance = await plugin.render({} as PreviewContext);
    assert.equal(calls, 1);
    instance.destroy();
  });
});
