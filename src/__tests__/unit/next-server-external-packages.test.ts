import assert from 'node:assert/strict';
import test from 'node:test';
import nextConfig from '../../../next.config';

test('keeps ws outside the Next.js server bundle', () => {
  assert.ok(
    nextConfig.serverExternalPackages?.includes('ws'),
    'bundling ws turns its optional bufferutil require into an empty module that crashes on masked frames',
  );
});

test('keeps the runtime agent SDK outside the Next.js server bundle', () => {
  assert.ok(
    nextConfig.serverExternalPackages?.includes('@zerone-agent/open-agent-sdk'),
    'bundling the agent SDK makes Turbopack trace runtime workspace paths as build inputs',
  );
});
