import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadPreviewNativeBinding } from '../../lib/preview-native-loader';

describe('scoped preview native loader', () => {
  it('loads the exact packaged production binding', () => {
    let requested = '';
    const binding = { openScoped: () => 7, openScopedWrite: () => 8, copyMetadata: () => {}, openScopedDirectory: () => 9, openChild: () => 10, replaceChild: () => {}, removeStagedChild: () => {} };
    assert.equal(loadPreviewNativeBinding('/app', 'darwin', file => { requested = file; return binding; }), binding);
    assert.equal(requested, path.join('/app', 'native', 'build', 'Release', 'preview_scoped.node'));
  });

  it('fails closed for unsupported platforms, invalid exports and missing modules', () => {
    assert.throws(() => loadPreviewNativeBinding('/app', 'win32', () => { throw new Error('must not load'); }), /unsupported/i);
    assert.throws(() => loadPreviewNativeBinding('/app', 'linux', () => ({})), /binding/i);
    assert.throws(() => loadPreviewNativeBinding('/app', 'linux', () => ({ openScoped: () => 7 })), /binding/i);
    assert.throws(() => loadPreviewNativeBinding('/app', 'linux', () => { throw new Error('missing'); }), /binding/i);
  });
});
