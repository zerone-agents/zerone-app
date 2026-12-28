import assert from 'node:assert/strict';
import test from 'node:test';
import { StreamRegistry } from '../../lib/stream-registry';
import { assistantHandler, consumeToolResultCount, recordAssistantToolUseCounts, type StreamContext } from '../../lib/agent-client/stream-handlers';
import type { AgentRuntimeEvent } from '../../types';

function createControlledStream(registry: StreamRegistry, sessionId: string) {
  let controller!: ReadableStreamDefaultController<AgentRuntimeEvent>;
  let signal!: AbortSignal;

  registry.register(sessionId, (abortController) => {
    signal = abortController.signal;
    return new ReadableStream<AgentRuntimeEvent>({
      start(c) {
        controller = c;
      },
    });
  }, { sdkSessionId: '' });

  const emit = async (event: AgentRuntimeEvent) => {
    controller.enqueue(event);
    await new Promise((resolve) => setImmediate(resolve));
  };

  const close = () => {
    controller.close();
  };

  return { emit, close, getSignal: () => signal };
}

test('immediately steers while waiting for the first model response', () => {
  const registry = new StreamRegistry();
  const sessionId = 'steer-initial-wait';
  try {
    const stream = createControlledStream(registry, sessionId);
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, true);
    assert.equal(registry.getSnapshot(sessionId)?.isSteered, true);
  } finally {
    registry.dispose();
  }
});

test('immediately steers after all tool calls complete while waiting for the next model response and preserves final content', async () => {
  const registry = new StreamRegistry();
  const sessionId = 'steer-after-tool-result';
  try {
    const stream = createControlledStream(registry, sessionId);

    await stream.emit({ type: 'reasoning', data: 'Let me inspect the file.' });
    await stream.emit({ type: 'text', data: 'Checking now.' });
    await stream.emit({
      type: 'tool_use_pending',
      data: JSON.stringify({ tool_name: 'Read', tool_use_id: 'tu-1' }),
    });
    await stream.emit({
      type: 'tool_use',
      data: JSON.stringify({ id: 'tu-1', name: 'Read', input: { path: 'README.md' } }),
    });
    await stream.emit({
      type: 'tool_result',
      data: JSON.stringify({ tool_use_id: 'tu-1', content: '# Hello', is_error: false }),
    });

    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, true);
    assert.equal(registry.getSnapshot(sessionId)?.isSteered, true);

    stream.close();
    const terminal = await registry.waitForCompletion(sessionId);
    assert.equal(terminal?.phase, 'stopped');
    assert.equal(terminal?.isSteered, true);
    assert.ok(terminal?.finalMessageContent);

    const blocks = JSON.parse(terminal!.finalMessageContent!) as Array<{ type: string; tool_use_id?: string; id?: string; text?: string; reasoning?: string }>;
    assert.deepEqual(
      blocks.map((b) => b.type),
      ['reasoning', 'text', 'tool_use', 'tool_result'],
    );
    assert.equal(blocks[0].reasoning, 'Let me inspect the file.');
    assert.equal(blocks[1].text, 'Checking now.');
    assert.equal(blocks[2].id, 'tu-1');
    assert.equal(blocks[3].tool_use_id, 'tu-1');
  } finally {
    registry.dispose();
  }
});

test('does not abort mid-tool or during partial parallel tool results, then steers immediately once all finish', async () => {
  const registry = new StreamRegistry();
  const sessionId = 'steer-parallel-tools';
  try {
    const stream = createControlledStream(registry, sessionId);

    // Pending tool call before execution starts
    await stream.emit({
      type: 'tool_use_pending',
      data: JSON.stringify({ tool_name: 'Bash', tool_use_id: 'tu-a' }),
    });
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, false);
    registry.cancelSteer(sessionId);

    // Both tools executing
    await stream.emit({
      type: 'tool_use',
      data: JSON.stringify({ id: 'tu-a', name: 'Bash', input: { command: 'ls' } }),
    });
    await stream.emit({
      type: 'tool_use',
      data: JSON.stringify({ id: 'tu-b', name: 'Read', input: { path: 'a.ts' } }),
    });
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, false);
    registry.cancelSteer(sessionId);

    // Only one of the two tools has finished
    await stream.emit({
      type: 'tool_result',
      data: JSON.stringify({ tool_use_id: 'tu-a', content: 'ok', is_error: false }),
    });
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, false);
    registry.cancelSteer(sessionId);

    // Second tool finishes -> now waiting for next model response
    await stream.emit({
      type: 'tool_result',
      data: JSON.stringify({ tool_use_id: 'tu-b', content: 'done', is_error: false }),
    });
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, true);
    assert.equal(registry.getSnapshot(sessionId)?.isSteered, true);
  } finally {
    registry.dispose();
  }
});

test('defers steer to pendingSteers during active text or thinking output and supports cancelSteer', async () => {
  const registry = new StreamRegistry();
  const sessionId = 'steer-active-output';
  try {
    const stream = createControlledStream(registry, sessionId);

    // Complete a tool first so we verify turn 2 output still defers properly
    await stream.emit({
      type: 'tool_use',
      data: JSON.stringify({ id: 'tu-1', name: 'Read', input: { path: 'x.ts' } }),
    });
    await stream.emit({
      type: 'tool_result',
      data: JSON.stringify({ tool_use_id: 'tu-1', content: 'data', is_error: false }),
    });

    // Turn 2 starts streaming thinking token
    await stream.emit({ type: 'reasoning', data: 'Thinking about next step' });
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, false);
    assert.equal(registry.getSnapshot(sessionId)?.isSteered, undefined);

    // Cancelling the pending steer prevents interruptAtSteerBoundary from aborting
    registry.cancelSteer(sessionId);
    assert.equal(registry.interruptAtSteerBoundary(sessionId), false);
    assert.equal(stream.getSignal().aborted, false);

    // Streaming text also defers and can be consumed at the next safe boundary
    await stream.emit({ type: 'text', data: 'Here is the answer so far.' });
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, false);
    assert.equal(registry.interruptAtSteerBoundary(sessionId), true);
    assert.equal(stream.getSignal().aborted, true);
    assert.equal(registry.getSnapshot(sessionId)?.isSteered, true);
  } finally {
    registry.dispose();
  }
});

test('does not immediately abort while a permission prompt or user question is pending', async () => {
  const registry = new StreamRegistry();
  const sessionId = 'steer-interactive-prompt';
  try {
    const stream = createControlledStream(registry, sessionId);

    await stream.emit({
      type: 'permission_request',
      data: JSON.stringify({
        permissionRequestId: 'perm-1',
        toolName: 'Bash',
        toolInput: { command: 'rm -rf tmp' },
      }),
    });
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, false);
    registry.cancelSteer(sessionId);

    await stream.emit({
      type: 'permission_resolved',
      data: JSON.stringify({ permissionRequestId: 'perm-1' }),
    });
    await stream.emit({
      type: 'user_question',
      data: JSON.stringify({ questionId: 'q-1', question: 'Continue?', options: [] }),
    });
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, false);
    registry.cancelSteer(sessionId);

    await stream.emit({
      type: 'question_resolved',
      data: JSON.stringify({ questionId: 'q-1' }),
    });
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, true);
    assert.equal(registry.getSnapshot(sessionId)?.isSteered, true);
  } finally {
    registry.dispose();
  }
});

test('immediately steers while waiting during a retry backoff', async () => {
  const registry = new StreamRegistry();
  const sessionId = 'steer-during-retry';
  try {
    const stream = createControlledStream(registry, sessionId);

    await stream.emit({
      type: 'status',
      data: JSON.stringify({ notification: true, title: 'Retrying', attempt: 1 }),
    });
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, true);
    assert.equal(registry.getSnapshot(sessionId)?.isSteered, true);
  } finally {
    registry.dispose();
  }
});

test('does not abort when a second turn reuses the same tool_use id until the second tool_result arrives', async () => {
  const registry = new StreamRegistry();
  const sessionId = 'steer-reused-tool-id';
  try {
    const stream = createControlledStream(registry, sessionId);

    // Turn 1: Read(abc) completes
    await stream.emit({
      type: 'tool_use',
      data: JSON.stringify({ id: 'abc', name: 'Read', input: { path: 'first.ts' } }),
    });
    await stream.emit({
      type: 'tool_result',
      data: JSON.stringify({ tool_use_id: 'abc', content: 'first-content', is_error: false }),
    });

    // Turn 2: Read(abc) starts with the SAME tool_use id, result not yet returned
    await stream.emit({
      type: 'tool_use',
      data: JSON.stringify({ id: 'abc', name: 'Read', input: { path: 'second.ts' } }),
    });
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, false);
    assert.equal(registry.getSnapshot(sessionId)?.isSteered, undefined);
    registry.cancelSteer(sessionId);

    // Turn 2: Read(abc) finishes -> waiting for next model response -> steer immediately aborts
    await stream.emit({
      type: 'tool_result',
      data: JSON.stringify({ tool_use_id: 'abc', content: 'second-content', is_error: false }),
    });
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, true);
    assert.equal(registry.getSnapshot(sessionId)?.isSteered, true);
  } finally {
    registry.dispose();
  }
});

test('tracks parallel calls sharing the same tool_use id until every result arrives', async () => {
  const registry = new StreamRegistry();
  const sessionId = 'steer-parallel-same-id';
  try {
    const stream = createControlledStream(registry, sessionId);

    await stream.emit({
      type: 'tool_use',
      data: JSON.stringify({ id: 'dup', name: 'Read', input: { path: 'a.ts' } }),
    });
    await stream.emit({
      type: 'tool_use',
      data: JSON.stringify({ id: 'dup', name: 'Read', input: { path: 'b.ts' } }),
    });

    await stream.emit({
      type: 'tool_result',
      data: JSON.stringify({ tool_use_id: 'dup', content: 'a', is_error: false }),
    });
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, false);
    registry.cancelSteer(sessionId);

    await stream.emit({
      type: 'tool_result',
      data: JSON.stringify({ tool_use_id: 'dup', content: 'b', is_error: false }),
    });
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, true);
    assert.equal(registry.getSnapshot(sessionId)?.isSteered, true);
  } finally {
    registry.dispose();
  }
});

test('does not abort during reused tool_use_pending before tool_use arrives, and transfers without double counting', async () => {
  const registry = new StreamRegistry();
  const sessionId = 'steer-reused-tool-pending';
  try {
    const stream = createControlledStream(registry, sessionId);

    // Turn 1: Read(abc) goes through pending -> tool_use -> tool_result
    await stream.emit({
      type: 'tool_use_pending',
      data: JSON.stringify({ tool_name: 'Read', tool_use_id: 'abc' }),
    });
    await stream.emit({
      type: 'tool_use',
      data: JSON.stringify({ id: 'abc', name: 'Read', input: { path: 'first.ts' } }),
    });
    await stream.emit({
      type: 'tool_result',
      data: JSON.stringify({ tool_use_id: 'abc', content: 'first', is_error: false }),
    });

    // Turn 2: same ID 'abc' emits ONLY tool_use_pending so far
    await stream.emit({
      type: 'tool_use_pending',
      data: JSON.stringify({ tool_name: 'Read', tool_use_id: 'abc' }),
    });
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, false);
    assert.equal(registry.getSnapshot(sessionId)?.isSteered, undefined);
    registry.cancelSteer(sessionId);

    // Turn 2: promoted to tool_use -> still in flight (must NOT double count)
    await stream.emit({
      type: 'tool_use',
      data: JSON.stringify({ id: 'abc', name: 'Read', input: { path: 'second.ts' } }),
    });
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, false);
    registry.cancelSteer(sessionId);

    // Turn 2: single tool_result finishes it cleanly -> steer aborts immediately
    await stream.emit({
      type: 'tool_result',
      data: JSON.stringify({ tool_use_id: 'abc', content: 'second', is_error: false }),
    });
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, true);
    assert.equal(registry.getSnapshot(sessionId)?.isSteered, true);
  } finally {
    registry.dispose();
  }
});

test('counts duplicate same-turn tool_use blocks so armed steer waits until both tool_results arrive', () => {
  const counts = recordAssistantToolUseCounts([
    { type: 'tool_use', id: 'abc' },
    { type: 'tool_use', id: 'abc' },
  ]);
  assert.equal(counts.get('abc'), 2);

  // First tool_result arrives while steer is armed: 1 call is still in flight
  assert.equal(consumeToolResultCount(counts, 'abc'), 1);
  // Second tool_result arrives: now safe boundary is reached
  assert.equal(consumeToolResultCount(counts, 'abc'), 0);
  // Extra/duplicate result does not underflow
  assert.equal(consumeToolResultCount(counts, 'abc'), 0);
});

test('clears dropped unpromoted tool_use_pending previews when assistant message completes', async () => {
  const registry = new StreamRegistry();
  const sessionId = 'steer-dropped-pending-preview';
  try {
    const stream = createControlledStream(registry, sessionId);
    const queued: AgentRuntimeEvent[] = [];
    const ctx = { enqueue: (e: AgentRuntimeEvent) => queued.push(e) } as unknown as StreamContext;
    const flush = async () => {
      while (queued.length > 0) await stream.emit(queued.shift()!);
    };

    // Turn 1: Read(abc) completes
    await stream.emit({
      type: 'tool_use',
      data: JSON.stringify({ id: 'abc', name: 'Read', input: { path: 'first.ts' } }),
    });
    await stream.emit({
      type: 'tool_result',
      data: JSON.stringify({ tool_use_id: 'abc', content: 'first', is_error: false }),
    });

    // Turn 2: parallel empty-arg preview for reused 'abc' (dropped by SDK), valid preview for 'xyz',
    // and brand-new dropped preview 'zzz'
    await stream.emit({
      type: 'tool_use_pending',
      data: JSON.stringify({ tool_name: 'Read', tool_use_id: 'abc' }),
    });
    await stream.emit({
      type: 'tool_use_pending',
      data: JSON.stringify({ tool_name: 'Read', tool_use_id: 'xyz' }),
    });
    await stream.emit({
      type: 'tool_use_pending',
      data: JSON.stringify({ tool_name: 'Read', tool_use_id: 'zzz' }),
    });

    // Complete assistant message contains ONLY Read(xyz)
    assistantHandler({
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', id: 'xyz', name: 'Read', input: { path: 'second.ts' } }],
      },
    } as unknown as Parameters<typeof assistantHandler>[0], ctx);
    await flush();

    // xyz is still executing -> must NOT abort
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, false);
    registry.cancelSteer(sessionId);

    // xyz completes -> dropped previews 'abc' and 'zzz' are gone, so steer aborts immediately
    await stream.emit({
      type: 'tool_result',
      data: JSON.stringify({ tool_use_id: 'xyz', content: 'second', is_error: false }),
    });
    assert.equal(registry.requestSteer(sessionId), true);
    assert.equal(stream.getSignal().aborted, true);
    assert.equal(registry.getSnapshot(sessionId)?.isSteered, true);
  } finally {
    registry.dispose();
  }
});
