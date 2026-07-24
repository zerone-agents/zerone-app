import assert from 'node:assert/strict';
import { test } from 'node:test';

import { notifySessionArchived, notifySessionCreated, notifySessionListChanged, subscribeToSessionArchived } from '../../lib/session-list-events';

test('notifies the session list after a session becomes active', () => {
  const target = new EventTarget();
  let received = false;
  target.addEventListener('session-updated', () => {
    received = true;
  });

  notifySessionListChanged(target);

  assert.equal(received, true);
});

test('notifies the session list immediately after a session is created', () => {
  const target = new EventTarget();
  let workingDirectory: string | undefined;
  target.addEventListener('session-created', (event) => {
    workingDirectory = (event as CustomEvent<{ workingDirectory?: string }>).detail.workingDirectory;
  });

  notifySessionCreated('/tmp/workspace', target);

  assert.equal(workingDirectory, '/tmp/workspace');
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
