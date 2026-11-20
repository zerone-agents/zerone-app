import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadPreviewNativeBinding } from '../../lib/preview-native-loader';

describe('scoped preview native loader', () => {
  it('loads the exact packaged production binding on every supported platform', () => {
    let requested = '';
    const binding = { openScoped: () => 7, openScopedWrite: () => 8, copyMetadata: () => {}, openScopedDirectory: () => 9, openChild: () => 10, replaceChild: () => {}, removeStagedChild: () => {} };
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      assert.equal(loadPreviewNativeBinding('/app', platform, file => { requested = file; return binding; }), binding, platform);
    }
    assert.equal(requested, path.join('/app', 'native', 'build', 'Release', 'preview_scoped.node'));
  });

  it('fails closed for unsupported platforms, invalid exports and missing modules', () => {
    assert.throws(() => loadPreviewNativeBinding('/app', 'freebsd', () => { throw new Error('must not load'); }), /unsupported/i);
    assert.throws(() => loadPreviewNativeBinding('/app', 'linux', () => ({})), /binding/i);
    assert.throws(() => loadPreviewNativeBinding('/app', 'linux', () => ({ openScoped: () => 7 })), /binding/i);
    assert.throws(() => loadPreviewNativeBinding('/app', 'linux', () => { throw new Error('missing'); }), /binding/i);
  });
});
