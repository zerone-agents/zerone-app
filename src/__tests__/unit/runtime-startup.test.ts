import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldResetStaleRuntimeState } from '../../lib/db/runtime-startup';

test('resets stale runtime state for the development server', () => {
  assert.equal(shouldResetStaleRuntimeState({ NODE_ENV: 'development' }), true);
});

test('resets packaged Zerone but not build or test processes', () => {
  assert.equal(shouldResetStaleRuntimeState({ NODE_ENV: 'production', ZERONE: '1' }), true);
  assert.equal(shouldResetStaleRuntimeState({ NODE_ENV: 'production' }), false);
  assert.equal(shouldResetStaleRuntimeState({ NODE_ENV: 'test' }), false);
});
