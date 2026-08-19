import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendStreamErrorMessage,
  makeStreamErrorMessage,
  reconcileStreamErrorMessage,
} from '../../lib/stream-error-message';

test('shows one local error immediately for each stream generation', () => {
  const first = makeStreamErrorMessage('session-1', 'usage limit reached', 1000);
  const sameGeneration = makeStreamErrorMessage('session-1', 'usage limit reached', 1000);
  const nextGeneration = makeStreamErrorMessage('session-1', 'usage limit reached', 2000);

  let messages = appendStreamErrorMessage([], first);
  messages = appendStreamErrorMessage(messages, sameGeneration);
  assert.deepEqual(messages.map((message) => message.id), [first.id]);

  messages = appendStreamErrorMessage(messages, nextGeneration);
  assert.deepEqual(messages.map((message) => message.id), [first.id, nextGeneration.id]);
});

test('replaces the immediate local error with its persisted message', () => {
  const local = makeStreamErrorMessage('session-1', 'usage limit reached', 1000);
  const saved = { ...local, id: 'persisted-error-id' };

  assert.deepEqual(reconcileStreamErrorMessage([local], local.id, saved), [saved]);
  assert.deepEqual(reconcileStreamErrorMessage([saved, local], local.id, saved), [saved]);
});
