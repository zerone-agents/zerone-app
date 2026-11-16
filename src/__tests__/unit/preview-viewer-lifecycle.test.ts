import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PreviewViewerLifecycle } from '../../lib/preview-viewer-lifecycle';

describe('preview viewer lifecycle', () => {
  it('destroys the previous viewer when a newer load completes', async () => {
    const lifecycle = new PreviewViewerLifecycle();
    const destroyed: string[] = [];
    await lifecycle.replace(async () => ({ destroy: () => destroyed.push('first') }));
    await lifecycle.replace(async () => ({ destroy: () => destroyed.push('second') }));
    assert.deepEqual(destroyed, ['first']);
    lifecycle.destroy();
    assert.deepEqual(destroyed, ['first', 'second']);
  });
  it('destroys an out-of-order or unmounted viewer as soon as it loads', async () => {
    const lifecycle = new PreviewViewerLifecycle();
    let complete!: (viewer: { destroy(): void }) => void;
    const destroyed: string[] = [];
    const slow = lifecycle.replace(() => new Promise(resolve => { complete = resolve; }));
    await lifecycle.replace(async () => ({ destroy: () => destroyed.push('new') }));
    complete({ destroy: () => destroyed.push('stale') });
    await slow;
    lifecycle.destroy();
    assert.deepEqual(destroyed, ['stale', 'new']);
  });
  it('does not start a viewer after an async factory becomes stale', async () => {
    const lifecycle = new PreviewViewerLifecycle();
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    let created = false;
    const pending = lifecycle.replace(async isCurrent => {
      await wait;
      if (!isCurrent()) return null;
      created = true;
      return { destroy() {} };
    });
    lifecycle.destroy();
    release();
    await pending;
    assert.equal(created, false);
  });
  it('ignores stale failures but propagates failures of the current viewer', async () => {
    const lifecycle = new PreviewViewerLifecycle();
    let reject!: (error: Error) => void;
    const stale = lifecycle.replace(() => new Promise((_resolve, fail) => { reject = fail; }));
    await lifecycle.replace(async () => ({ destroy() {} }));
    reject(new Error('stale failure'));
    await stale;
    await assert.rejects(lifecycle.replace(async () => { throw new Error('current failure'); }), /current failure/);
  });
});
