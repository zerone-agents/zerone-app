import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  insertPendingChildToolUseBlock,
  insertChildToolUseBlock,
  insertChildToolResultBlock,
} from '../../lib/stream-session-manager/stream-blocks';
import type { ActiveStream } from '../../lib/stream-session-manager/stream-blocks';

function makeStream(): ActiveStream {
  return {
    sessionId: 'test-session',
    abortController: new AbortController(),
    snapshot: {
      sessionId: 'test-session',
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
      startedAt: Date.now(),
      completedAt: null,
      error: null,
      errorCode: null,
      errorParams: null,
      finalMessageContent: null,
      pendingQuestions: [],
    },
    idleCheckTimer: null,
    lastEventTime: Date.now(),
    gcTimer: null,
    accumulatedText: '',
    accumulatedReasoning: '',
    streamingBlocksArray: [
      {
        type: 'tool_use',
        id: 'tu-parent-1',
        toolName: 'Task',
        toolId: 'parent-1',
        content: JSON.stringify({ description: 'parent task' }),
        isStreaming: false,
      },
    ],
    toolUsesArray: [],
    toolResultsArray: [],
    toolOutputAccumulated: '',
    toolTimeoutInfo: null,
    isIdleTimeout: false,
    isUserStopped: false,
    sendMessageFn: null,
    _emitRafId: null,
  };
}

describe('stream-blocks child tool lifecycle', () => {
  it('pending child tool use is replaced by real tool use', () => {
    const stream = makeStream();

    insertPendingChildToolUseBlock(stream, 'parent-1', {
      tool_name: 'bash',
      tool_use_id: 'child-1',
    });

    const childrenBefore = stream.streamingBlocksArray[0].children;
    assert.equal(childrenBefore?.length, 1);
    assert.equal(childrenBefore![0].isPending, true);

    insertChildToolUseBlock(stream, 'parent-1', {
      id: 'child-1',
      name: 'bash',
      input: { command: 'ls' },
    });

    const childrenAfter = stream.streamingBlocksArray[0].children;
    assert.equal(childrenAfter?.length, 1);
    assert.equal(childrenAfter![0].isPending, false);
    assert.equal(childrenAfter![0].content, JSON.stringify({ command: 'ls' }));
  });

  it('child tool result clears pending and appends result', () => {
    const stream = makeStream();

    insertPendingChildToolUseBlock(stream, 'parent-1', {
      tool_name: 'bash',
      tool_use_id: 'child-1',
    });
    insertChildToolResultBlock(stream, 'parent-1', {
      tool_use_id: 'child-1',
      content: 'output',
      is_error: false,
    });

    const children = stream.streamingBlocksArray[0].children;
    assert.equal(children?.length, 2);
    assert.equal(children![0].isPending, false);
    assert.equal(children![0].isStreaming, false);
    assert.equal(children![1].type, 'tool_result');
    assert.equal(children![1].content, 'output');
  });
});
