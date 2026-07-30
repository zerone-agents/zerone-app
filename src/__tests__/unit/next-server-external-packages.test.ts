import assert from 'node:assert/strict';
import test from 'node:test';
import nextConfig from '../../../next.config';

test('keeps ws outside the Next.js server bundle', () => {
  assert.ok(
    nextConfig.serverExternalPackages?.includes('ws'),
    'bundling ws turns its optional bufferutil require into an empty module that crashes on masked frames',
  );
});
