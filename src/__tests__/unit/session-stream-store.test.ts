import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  clearSessionStreamStore,
  getSessionSnapshot,
  getSessionStreamSummaries,
  setSessionSnapshot,
  subscribeSessionLifecycle,
  subscribeSessionSummaries,
} from '../../lib/session-stream-store';
import type { SessionStreamSnapshot } from '../../types';

function snapshot(
  sessionId: string,
  overrides: Partial<SessionStreamSnapshot> = {},
): SessionStreamSnapshot {
  return {
    sessionId,
    phase: 'active',
    streamingContent: '',
    streamingReasoning: '',
    streamingBlocks: [],
    toolUses: [],
    toolResults: [],
    streamingToolOutput: '',
    statusText: undefined,
    pendingPermission: null,
    permissionResolved: null,
    startedAt: 1,
    completedAt: null,
    error: null,
    errorCode: null,
    errorParams: null,
    finalMessageContent: null,
    pendingQuestions: [],
    ...overrides,
  };
}

beforeEach(() => clearSessionStreamStore());

test('ignores an older sequenced snapshot', () => {
  setSessionSnapshot('one', 4, snapshot('one', { streamingContent: 'new' }));
  setSessionSnapshot('one', 3, snapshot('one', { streamingContent: 'old' }));

  assert.equal(getSessionSnapshot('one')?.streamingContent, 'new');
});

test('accepts a lower sequence from a newer runtime generation', () => {
  setSessionSnapshot('one', 40, snapshot('one', { startedAt: 1, streamingContent: 'old run' }));
  setSessionSnapshot('one', 1, snapshot('one', { startedAt: 2, streamingContent: 'new run' }));

  assert.equal(getSessionSnapshot('one')?.streamingContent, 'new run');
});

test('streaming content does not notify summary subscribers', () => {
  let notifications = 0;
  const unsubscribe = subscribeSessionSummaries(() => { notifications += 1; });

  setSessionSnapshot('one', 1, snapshot('one'));
  const afterInsert = notifications;
  setSessionSnapshot('one', 2, snapshot('one', { streamingContent: 'token' }));

  assert.equal(notifications, afterInsert);
  assert.equal(getSessionStreamSummaries().get('one')?.phase, 'active');
  unsubscribe();
});

test('emits permission and completion lifecycle transitions once', () => {
  const events: string[] = [];
  const unsubscribe = subscribeSessionLifecycle((event) => events.push(event.type));
  const permission = {
    permissionRequestId: 'permission-1',
    toolUseId: 'tool-1',
    toolName: 'Bash',
    toolInput: {},
  };

  setSessionSnapshot('one', 1, snapshot('one'));
  setSessionSnapshot('one', 2, snapshot('one', { pendingPermission: permission }));
  setSessionSnapshot('one', 3, snapshot('one', { pendingPermission: permission, streamingContent: 'x' }));
  setSessionSnapshot('one', 4, snapshot('one', { phase: 'completed', completedAt: 4 }));
  setSessionSnapshot('one', 5, snapshot('one', { phase: 'completed', completedAt: 4 }));

  assert.deepEqual(events, ['permission-request', 'completed']);
  unsubscribe();
});
