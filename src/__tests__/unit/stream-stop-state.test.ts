import test from 'node:test';
import assert from 'node:assert/strict';

import { createUserStoppedSnapshot } from '../../lib/stream-session-manager';
import type { SessionStreamSnapshot } from '../../types';

test('creates a terminal local snapshot when the user stops a reconnecting stream', () => {
  const snapshot: SessionStreamSnapshot = {
    sessionId: 'session-1',
    phase: 'reconnecting',
    streamingContent: 'partial output',
    streamingReasoning: '',
    streamingBlocks: [],
    toolUses: [],
    toolResults: [],
    streamingToolOutput: '',
    statusText: 'reconnecting',
    pendingPermission: null,
    permissionResolved: null,
    startedAt: 1,
    completedAt: null,
    error: null,
    errorCode: null,
    errorParams: null,
    finalMessageContent: null,
    pendingQuestions: [],
  };

  const stopped = createUserStoppedSnapshot(snapshot);

  assert.equal(stopped.phase, 'stopped');
  assert.equal(stopped.isUserStopped, true);
  assert.equal(stopped.statusText, undefined);
  assert.notEqual(stopped.completedAt, null);
  assert.equal(stopped.streamingContent, 'partial output');
  assert.equal(stopped.finalMessageContent, 'partial output');
});
