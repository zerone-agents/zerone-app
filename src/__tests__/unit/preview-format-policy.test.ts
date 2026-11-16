import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getPreviewPluginOrder, requiresOfflineFallback } from '../../lib/preview-format-policy';

describe('preview plugin precedence', () => {
  it('routes CSV to office and Markdown/MDX to text before fallback', () => {
    assert.ok(getPreviewPluginOrder('report.csv').indexOf('office') < getPreviewPluginOrder('report.csv').indexOf('text'));
    for (const file of ['README.md', 'guide.mdx', 'README.MD', 'guide.MDX']) {
      const order = getPreviewPluginOrder(file);
      assert.ok(order.indexOf('text') < order.indexOf('office'));
      assert.equal(order.at(-1), 'fallback');
    }
  });

  it('registers every plugin category with exactly one terminal fallback', () => {
    const order = getPreviewPluginOrder('unknown.bin');
    assert.deepEqual(new Set(order).size, order.length);
    assert.equal(order.at(-1), 'fallback');
    for (const plugin of ['image', 'pdf', 'office', 'text', 'video', 'audio', 'epub', 'xps', 'ofd', 'archive', 'email', 'drawing', 'xmind', 'cad', 'model3d', 'gis', 'asset'] as const) {
      assert.ok(order.includes(plugin), plugin);
    }
  });
  it('applies offline restrictions regardless of extension or MIME casing', () => {
    assert.equal(requiresOfflineFallback('GLTF', ''), true);
    assert.equal(requiresOfflineFallback('', 'APPLICATION/GEO+JSON'), true);
    assert.equal(requiresOfflineFallback('PDF', 'application/pdf'), false);
  });
});
