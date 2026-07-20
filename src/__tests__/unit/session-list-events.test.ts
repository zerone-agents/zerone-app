import assert from 'node:assert/strict';
import { test } from 'node:test';

import { notifySessionArchived, notifySessionListChanged, subscribeToSessionArchived } from '../../lib/session-list-events';

test('notifies the session list after a session becomes active', () => {
  const target = new EventTarget();
  let received = false;
  target.addEventListener('session-updated', () => {
    received = true;
  });

  notifySessionListChanged(target);

  assert.equal(received, true);
});

test('subscribes Archives to newly archived sessions', () => {
  const target = new EventTarget();
  let receivedSessionId: string | null = null;
  const unsubscribe = subscribeToSessionArchived((sessionId) => {
    receivedSessionId = sessionId;
  }, target);

  notifySessionArchived('archived-session', target);
  unsubscribe();

  assert.equal(receivedSessionId, 'archived-session');
});
