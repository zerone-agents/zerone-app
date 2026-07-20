import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shouldEnqueueInAppNotification } from '../../lib/session-notification-policy';

test('does not enqueue an in-app notification for the active session', () => {
  assert.equal(shouldEnqueueInAppNotification('active-session', 'active-session'), false);
});

test('enqueues an in-app notification for a background session', () => {
  assert.equal(shouldEnqueueInAppNotification('background-session', 'active-session'), true);
});
