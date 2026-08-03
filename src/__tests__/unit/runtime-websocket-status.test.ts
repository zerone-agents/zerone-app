import test from 'node:test';
import assert from 'node:assert/strict';

import { shouldShowWebSocketReconnecting } from '../../lib/runtime-websocket-status';

test('shows reconnecting for an active session while transport recovers', () => {
  assert.equal(shouldShowWebSocketReconnecting('active', 'reconnecting'), true);
  assert.equal(shouldShowWebSocketReconnecting('reconnecting', 'reconnecting'), true);
});

test('keeps normal status for connected or terminal sessions', () => {
  assert.equal(shouldShowWebSocketReconnecting('active', 'connected'), false);
  assert.equal(shouldShowWebSocketReconnecting('completed', 'reconnecting'), false);
  assert.equal(shouldShowWebSocketReconnecting('stopped', 'reconnecting'), false);
  assert.equal(shouldShowWebSocketReconnecting('error', 'reconnecting'), false);
  assert.equal(shouldShowWebSocketReconnecting(undefined, 'reconnecting'), false);
});
