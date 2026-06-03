import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  enqueueNotification,
  dequeueCurrent,
  removeNotification,
  clearQueue,
  getCurrent,
  getQueueSize,
  type NotificationItem,
} from '../../lib/notification-queue';

describe('notification-queue', () => {
  beforeEach(() => {
    clearQueue();
  });

  it('should start empty', () => {
    assert.equal(getCurrent(), null);
    assert.equal(getQueueSize(), 0);
  });

  it('should enqueue and set as current when empty', () => {
    const item: NotificationItem = {
      id: 'perm-1',
      type: 'permission',
      sessionId: 'sess-1',
      sessionTitle: 'My Project',
      projectName: 'Project A',
      summary: 'Bash',
      timestamp: Date.now(),
    };
    enqueueNotification(item);
    assert.deepEqual(getCurrent(), item);
    assert.equal(getQueueSize(), 0);
  });

  it('should queue second item when current is set', () => {
    const item1: NotificationItem = {
      id: 'perm-1', type: 'permission', sessionId: 's1',
      sessionTitle: 'A', projectName: 'P1', summary: 'Bash', timestamp: 1,
    };
    const item2: NotificationItem = {
      id: 'q-2', type: 'question', sessionId: 's2',
      sessionTitle: 'B', projectName: 'P2', summary: 'AskUser', timestamp: 2,
    };
    enqueueNotification(item1);
    enqueueNotification(item2);
    assert.deepEqual(getCurrent(), item1);
    assert.equal(getQueueSize(), 1);
  });

  it('should dequeue current and advance to next', () => {
    const item1: NotificationItem = {
      id: 'perm-1', type: 'permission', sessionId: 's1',
      sessionTitle: 'A', projectName: 'P1', summary: 'Bash', timestamp: 1,
    };
    const item2: NotificationItem = {
      id: 'q-2', type: 'question', sessionId: 's2',
      sessionTitle: 'B', projectName: 'P2', summary: 'AskUser', timestamp: 2,
    };
    enqueueNotification(item1);
    enqueueNotification(item2);
    const next = dequeueCurrent();
    assert.deepEqual(next, item2);
    assert.equal(getQueueSize(), 0);
  });

  it('should return null when dequeuing from empty queue', () => {
    assert.equal(dequeueCurrent(), null);
  });

  it('should remove notification by id from queue', () => {
    const item1: NotificationItem = {
      id: 'perm-1', type: 'permission', sessionId: 's1',
      sessionTitle: 'A', projectName: 'P1', summary: 'Bash', timestamp: 1,
    };
    const item2: NotificationItem = {
      id: 'q-2', type: 'question', sessionId: 's2',
      sessionTitle: 'B', projectName: 'P2', summary: 'AskUser', timestamp: 2,
    };
    const item3: NotificationItem = {
      id: 'perm-3', type: 'permission', sessionId: 's3',
      sessionTitle: 'C', projectName: 'P3', summary: 'Write', timestamp: 3,
    };
    enqueueNotification(item1);
    enqueueNotification(item2);
    enqueueNotification(item3);
    removeNotification('q-2');
    assert.equal(getQueueSize(), 1);
  });

  it('should remove current and advance', () => {
    const item1: NotificationItem = {
      id: 'perm-1', type: 'permission', sessionId: 's1',
      sessionTitle: 'A', projectName: 'P1', summary: 'Bash', timestamp: 1,
    };
    const item2: NotificationItem = {
      id: 'q-2', type: 'question', sessionId: 's2',
      sessionTitle: 'B', projectName: 'P2', summary: 'AskUser', timestamp: 2,
    };
    enqueueNotification(item1);
    enqueueNotification(item2);
    removeNotification('perm-1');
    assert.deepEqual(getCurrent(), item2);
    assert.equal(getQueueSize(), 0);
  });

  it('should ignore duplicate id', () => {
    const item: NotificationItem = {
      id: 'perm-1', type: 'permission', sessionId: 's1',
      sessionTitle: 'A', projectName: 'P1', summary: 'Bash', timestamp: 1,
    };
    enqueueNotification(item);
    enqueueNotification(item);
    assert.equal(getCurrent()?.id, 'perm-1');
    assert.equal(getQueueSize(), 0);
  });
});
