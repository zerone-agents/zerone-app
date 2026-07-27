/**
 * Tests the message queue singleton store.
 *
 * Run with: npx tsx --test src/__tests__/unit/message-queue.test.ts
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  enqueueMessage,
  dequeueMessage,
  peekMessage,
  removeMessage,
  steerMessage,
  clearQueue,
  getQueue,
  subscribeQueue,
} from '../../lib/message-queue';

const SESSION = 'session-1';

function makePayload(content: string) {
  return {
    content,
    files: [],
    badgeAppend: undefined,
    blocksJson: undefined,
    skillName: undefined,
  };
}

describe('message-queue', () => {
  beforeEach(() => {
    clearQueue(SESSION);
    clearQueue('session-2');
  });

  it('enqueue adds message to queue', () => {
    const id = enqueueMessage(SESSION, makePayload('hello'));
    assert.equal(getQueue(SESSION).length, 1);
    assert.equal(getQueue(SESSION)[0].content, 'hello');
    assert.equal(getQueue(SESSION)[0].id, id);
    assert.equal(getQueue(SESSION)[0].sessionId, SESSION);
  });

  it('dequeue returns FIFO order', () => {
    const id1 = enqueueMessage(SESSION, makePayload('first'));
    const id2 = enqueueMessage(SESSION, makePayload('second'));
    const next = dequeueMessage(SESSION);
    assert.equal(next?.id, id1);
    assert.equal(getQueue(SESSION).length, 1);
    assert.equal(getQueue(SESSION)[0].id, id2);
  });

  it('dequeue empty returns null', () => {
    assert.equal(dequeueMessage(SESSION), null);
  });

  it('peek returns head without removing it', () => {
    const id1 = enqueueMessage(SESSION, makePayload('first'));
    const id2 = enqueueMessage(SESSION, makePayload('second'));
    const head = peekMessage(SESSION);
    assert.equal(head?.id, id1);
    assert.equal(getQueue(SESSION).length, 2);
    assert.equal(getQueue(SESSION)[0].id, id1);
    assert.equal(getQueue(SESSION)[1].id, id2);
  });

  it('peek empty returns null', () => {
    assert.equal(peekMessage(SESSION), null);
  });

  it('remove cancels single message', () => {
    const id1 = enqueueMessage(SESSION, makePayload('first'));
    const id2 = enqueueMessage(SESSION, makePayload('second'));
    removeMessage(SESSION, id1);
    assert.equal(getQueue(SESSION).length, 1);
    assert.equal(getQueue(SESSION)[0].id, id2);
  });

  it('steer promotes messages in selection order ahead of ordinary FIFO items', () => {
    const first = enqueueMessage(SESSION, makePayload('first'));
    const second = enqueueMessage(SESSION, makePayload('second'));
    const third = enqueueMessage(SESSION, makePayload('third'));
    assert.equal(steerMessage(SESSION, third), true);
    assert.equal(steerMessage(SESSION, second), true);
    assert.deepEqual(getQueue(SESSION).map((message) => message.id), [third, second, first]);
    assert.ok(getQueue(SESSION)[0].steerOrder);
    assert.ok(getQueue(SESSION)[1].steerOrder);
    assert.equal(getQueue(SESSION)[2].steerOrder, undefined);
  });

  it('clearQueue empties session', () => {
    enqueueMessage(SESSION, makePayload('a'));
    clearQueue(SESSION);
    assert.equal(getQueue(SESSION).length, 0);
  });

  it('subscribe notifies on change', () => {
    let calls = 0;
    const unsub = subscribeQueue(SESSION, () => {
      calls++;
    });
    enqueueMessage(SESSION, makePayload('x'));
    assert.equal(calls, 1);
    dequeueMessage(SESSION);
    assert.equal(calls, 2);
    unsub();
    enqueueMessage(SESSION, makePayload('y'));
    assert.equal(calls, 2);
  });

  it('sessions are isolated', () => {
    enqueueMessage(SESSION, makePayload('a'));
    enqueueMessage('session-2', makePayload('b'));
    assert.equal(getQueue(SESSION).length, 1);
    assert.equal(getQueue('session-2').length, 1);
    clearQueue(SESSION);
    assert.equal(getQueue(SESSION).length, 0);
    assert.equal(getQueue('session-2').length, 1);
  });

  it('getQueue returns an immutable snapshot', () => {
    enqueueMessage(SESSION, makePayload('a'));
    const copy = getQueue(SESSION);
    assert.equal(copy.length, 1);
    copy.push({ id: 'x', sessionId: SESSION, createdAt: 0, content: 'mutated', files: [] });
    assert.equal(getQueue(SESSION).length, 1);
  });

  it('getQueue returns a cached snapshot when queue is unchanged', () => {
    enqueueMessage(SESSION, makePayload('a'));
    const first = getQueue(SESSION);
    const second = getQueue(SESSION);
    assert.equal(first, second);

    enqueueMessage(SESSION, makePayload('b'));
    const third = getQueue(SESSION);
    assert.notEqual(first, third);
    assert.equal(third.length, 2);
  });
});
