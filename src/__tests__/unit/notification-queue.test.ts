import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  enqueueNotification,
  dequeueCurrent,
  removeNotification,
  removeNotificationsForSession,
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

  it('should remove current and all queued notifications for a session while preserving others', () => {
    const s1a: NotificationItem = {
      id: 'perm-1', type: 'permission', sessionId: 's1',
      sessionTitle: 'S1', projectName: 'P1', summary: 'Bash', timestamp: 1,
    };
    const s1b: NotificationItem = {
      id: 'q-1', type: 'question', sessionId: 's1',
      sessionTitle: 'S1', projectName: 'P1', summary: 'Question', timestamp: 2,
    };
    const s2a: NotificationItem = {
      id: 'completed-s2', type: 'completed', sessionId: 's2',
      sessionTitle: 'S2', projectName: 'P2', summary: 'Done', timestamp: 3,
    };
    const s1c: NotificationItem = {
      id: 'completed-s1', type: 'completed', sessionId: 's1',
      sessionTitle: 'S1', projectName: 'P1', summary: 'Done', timestamp: 4,
    };
    const s3a: NotificationItem = {
      id: 'perm-3', type: 'permission', sessionId: 's3',
      sessionTitle: 'S3', projectName: 'P3', summary: 'Write', timestamp: 5,
    };

    enqueueNotification(s1a);
    enqueueNotification(s1b);
    enqueueNotification(s2a);
    enqueueNotification(s1c);
    enqueueNotification(s3a);

    assert.equal(removeNotificationsForSession('s1'), true);
    assert.deepEqual(getCurrent(), s2a);
    assert.equal(getQueueSize(), 1);
    assert.deepEqual(dequeueCurrent(), s3a);
    assert.equal(getQueueSize(), 0);
  });

  it('should remove only queued notifications for a session without disturbing a different current notification', () => {
    const s2a: NotificationItem = {
      id: 'perm-2', type: 'permission', sessionId: 's2',
      sessionTitle: 'S2', projectName: 'P2', summary: 'Bash', timestamp: 1,
    };
    const s1a: NotificationItem = {
      id: 'q-1', type: 'question', sessionId: 's1',
      sessionTitle: 'S1', projectName: 'P1', summary: 'Q1', timestamp: 2,
    };
    const s3a: NotificationItem = {
      id: 'perm-3', type: 'permission', sessionId: 's3',
      sessionTitle: 'S3', projectName: 'P3', summary: 'Write', timestamp: 3,
    };
    const s1b: NotificationItem = {
      id: 'completed-s1', type: 'completed', sessionId: 's1',
      sessionTitle: 'S1', projectName: 'P1', summary: 'Done', timestamp: 4,
    };

    enqueueNotification(s2a);
    enqueueNotification(s1a);
    enqueueNotification(s3a);
    enqueueNotification(s1b);

    assert.equal(removeNotificationsForSession('s1'), true);
    assert.deepEqual(getCurrent(), s2a);
    assert.equal(getQueueSize(), 1);
    assert.deepEqual(dequeueCurrent(), s3a);
  });

  it('should clear current to null when all notifications belong to the removed session', () => {
    enqueueNotification({
      id: 'perm-1', type: 'permission', sessionId: 's1',
      sessionTitle: 'S1', projectName: 'P1', summary: 'Bash', timestamp: 1,
    });
    enqueueNotification({
      id: 'completed-s1', type: 'completed', sessionId: 's1',
      sessionTitle: 'S1', projectName: 'P1', summary: 'Done', timestamp: 2,
    });

    assert.equal(removeNotificationsForSession('s1'), true);
    assert.equal(getCurrent(), null);
    assert.equal(getQueueSize(), 0);
  });

  it('should return false when sessionId is empty or has no notifications', () => {
    const item: NotificationItem = {
      id: 'perm-1', type: 'permission', sessionId: 's1',
      sessionTitle: 'S1', projectName: 'P1', summary: 'Bash', timestamp: 1,
    };
    enqueueNotification(item);

    assert.equal(removeNotificationsForSession(''), false);
    assert.equal(removeNotificationsForSession('missing'), false);
    assert.deepEqual(getCurrent(), item);
    assert.equal(getQueueSize(), 0);
  });
});
