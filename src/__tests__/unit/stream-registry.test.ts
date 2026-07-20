import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { StreamRegistry, getStreamRegistry } from '../../lib/stream-registry';
import { GC_DELAY_MS } from '../../lib/stream-registry/types';

function makeFakeSSEStream(events: string[]): ReadableStream<string> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const e of events) controller.enqueue(encoder.encode(e));
      controller.close();
    },
  }) as unknown as ReadableStream<string>;
}

/**
 * Create a stream that stays open until the abort signal fires (mimicking a
 * real SDK stream that reacts to AbortController). When aborted, the stream
 * errors so the consumer observes the interruption.
 */
function makeAbortableStream(
  signal: AbortSignal,
): ReadableStream<string> {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      if (signal.aborted) {
        controller.error(new Error('aborted'));
        return;
      }
      signal.addEventListener(
        'abort',
        () => controller.error(new Error('aborted')),
        { once: true },
      );
    },
  });
  return stream as unknown as ReadableStream<string>;
}

/**
 * The production agent client closes its stream normally after cancellation
 * instead of surfacing an errored read. The registry must still classify that
 * EOF as stopped when its runtime controller was aborted.
 */
function makeCleanClosingAbortableStream(
  signal: AbortSignal,
): ReadableStream<string> {
  return new ReadableStream<string>({
    start(controller) {
      if (signal.aborted) {
        controller.close();
        return;
      }
      signal.addEventListener('abort', () => controller.close(), { once: true });
    },
  });
}

/**
 * Drain at least `minChunks` chunks from a subscriber stream, returning the
 * decoded concatenation. Returns as soon as the requested count is reached or
 * the stream closes. The reader is always released (cancelled) before return
 * so the subscriber stream doesn't keep the process alive.
 */
async function drainChunks(
  stream: ReadableStream<Uint8Array>,
  minChunks: number,
  timeoutMs = 2000,
): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let received = '';
  let count = 0;
  const deadline = Date.now() + timeoutMs;
  try {
    while (count < minChunks && Date.now() < deadline) {
      const result = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value: undefined }>((resolve) =>
          setTimeout(() => resolve({ done: true, value: undefined }), 50),
        ),
      ]);
      if (result.done) break;
      if (result.value) {
        received += decoder.decode(result.value, { stream: true });
        count++;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return received;
}

describe('StreamRegistry', () => {
  let reg: StreamRegistry;

  beforeEach(() => {
    // Each test gets a fresh instance via the singleton reset path.
    // We construct directly to bypass the global singleton so tests are isolated.
    reg = new StreamRegistry();
  });

  afterEach(() => {
    // Clear the idle interval so the process can exit cleanly.
    reg.dispose();
  });

  it('register creates state and subscribe receives events', async () => {
    const sessionId = 'sr-register-1';
    reg.register(
      sessionId,
      () => makeFakeSSEStream(['data: hello\n\n', 'data: world\n\n']),
      { sdkSessionId: 'sdk-register-1' },
    );

    const sub = reg.subscribe(sessionId);
    assert.ok(sub, 'subscribe should return a stream for a registered session');

    const received = await drainChunks(sub!, 1);
    assert.ok(received.length > 0, 'should receive at least one chunk');
    assert.match(received, /snapshot/);

    reg.interrupt(sessionId);
  });

  it('getStatus returns active for a registered stream', async () => {
    const sessionId = 'sr-status-1';
    let abortController: AbortController | null = null;
    reg.register(
      sessionId,
      (ac) => {
        abortController = ac;
        return makeAbortableStream(ac.signal);
      },
      { sdkSessionId: 'sdk-status-1' },
    );

    const active = reg.getStatus(sessionId);
    assert.equal(active.active, true);
    assert.equal(active.phase, 'active');

    reg.interrupt(sessionId);
    // Allow abort to propagate through the stream.
    await new Promise((r) => setTimeout(r, 100));

    const after = reg.getStatus(sessionId);
    assert.equal(after.active, false, 'phase should no longer be active');
    assert.equal(after.phase, 'stopped');
    assert.ok(abortController, 'abortController should have been passed to factory');
  });

  it('stale GC from a completed generation does not delete its replacement', async () => {
    const sessionId = 'sr-stale-gc-1';
    const nativeSetTimeout = globalThis.setTimeout;
    const gcCallbacks: Array<() => void> = [];

    globalThis.setTimeout = ((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      if (delay === GC_DELAY_MS) {
        gcCallbacks.push(() => callback(...args));
        return { unref() {} } as unknown as ReturnType<typeof setTimeout>;
      }
      return nativeSetTimeout(callback, delay, ...args);
    }) as typeof setTimeout;

    try {
      reg.register(
        sessionId,
        () => makeFakeSSEStream([]),
        { sdkSessionId: 'sdk-stale-gc-1' },
      );
      await new Promise((resolve) => nativeSetTimeout(resolve, 20));
      assert.equal(gcCallbacks.length, 1, 'completed generation should schedule GC');

      reg.register(
        sessionId,
        (ac) => makeAbortableStream(ac.signal),
        { sdkSessionId: 'sdk-stale-gc-2' },
      );

      gcCallbacks[0]();

      assert.equal(reg.getStatus(sessionId).active, true);
    } finally {
      globalThis.setTimeout = nativeSetTimeout;
    }
  });

  it('does not abort a completed generation when registering a new stream', async () => {
    const sessionId = 'sr-completed-generation-1';
    const completedGeneration = { controller: null as AbortController | null };

    reg.register(
      sessionId,
      (controller) => {
        completedGeneration.controller = controller;
        return makeFakeSSEStream([]);
      },
      { sdkSessionId: 'sdk-completed-generation-1' },
    );
    await new Promise((resolve) => setTimeout(resolve, 20));

    const completedController = completedGeneration.controller;
    assert.ok(completedController);
    assert.equal(completedController.signal.aborted, false);
    assert.equal(reg.getStatus(sessionId).phase, 'completed');

    reg.interrupt(sessionId);
    assert.equal(completedController.signal.aborted, false);

    reg.register(
      sessionId,
      (controller) => makeAbortableStream(controller.signal),
      { sdkSessionId: 'sdk-completed-generation-2' },
    );

    assert.equal(
      completedController.signal.aborted,
      false,
      'a replacement must not abort the completed generation retained for reconnection',
    );
  });

  it('unsubscribe does not abort the agent', async () => {
    const sessionId = 'sr-unsub-1';
    reg.register(
      sessionId,
      (ac) => makeAbortableStream(ac.signal),
      { sdkSessionId: 'sdk-unsub-1' },
    );

    const sub = reg.subscribe(sessionId);
    assert.ok(sub);
    const reader = sub!.getReader();
    await reader.read(); // consume the initial snapshot
    await reader.cancel();

    // Stream should still be active after subscriber cancellation.
    const status = reg.getStatus(sessionId);
    assert.equal(status.active, true, 'agent stream must remain active after unsubscribe');

    reg.interrupt(sessionId);
    await new Promise((r) => setTimeout(r, 50));
  });

  it('clears an answered permission from the authoritative snapshot', async () => {
    const sessionId = 'sr-permission-1';
    const permissionRequestId = 'permission-1';
    let streamController: ReadableStreamDefaultController<string> | undefined;
    reg.register(
      sessionId,
      (abortController) => new ReadableStream<string>({
        start(controller) {
          streamController = controller;
          controller.enqueue(`data: ${JSON.stringify({
            type: 'permission_request',
            data: JSON.stringify({
              permissionRequestId,
              toolUseId: 'tool-1',
              toolName: 'Task',
              toolInput: {},
            }),
          })}\n\n`);
          abortController.signal.addEventListener(
            'abort',
            () => controller.error(new Error('aborted')),
            { once: true },
          );
        },
      }),
      { sdkSessionId: 'sdk-permission-1' },
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(
      reg.getSnapshot(sessionId)?.pendingPermission?.permissionRequestId,
      permissionRequestId,
    );

    let published = false;
    const unsubscribe = reg.subscribeRuntime(sessionId, () => { published = true; });
    streamController?.enqueue(`data: ${JSON.stringify({
      type: 'permission_resolved',
      data: JSON.stringify({ permissionRequestId }),
    })}\n\n`);
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(reg.getSnapshot(sessionId)?.pendingPermission, null);
    assert.equal(published, true);
    unsubscribe?.();
    reg.interrupt(sessionId);
  });

  it('subscribe after stream completed delivers a completed snapshot', async () => {
    const sessionId = 'sr-completed-1';
    reg.register(
      sessionId,
      () => makeFakeSSEStream(['data: ping\n\n']),
      { sdkSessionId: 'sdk-completed-1' },
    );

    // Wait for the stream to be fully consumed and marked completed.
    await new Promise((r) => setTimeout(r, 100));

    const status = reg.getStatus(sessionId);
    assert.equal(status.phase, 'completed');

    const sub = reg.subscribe(sessionId);
    assert.ok(sub, 'subscribe should still return the cached snapshot before GC');

    const received = await drainChunks(sub!, 1);
    assert.match(received, /snapshot/);
    assert.match(received, /completed/);

    reg.interrupt(sessionId);
  });

  it('live subscriber stream closes immediately after the agent stream completes', async () => {
    const sessionId = 'sr-live-close-1';
    reg.register(
      sessionId,
      () => makeFakeSSEStream(['data: ping\n\n']),
      { sdkSessionId: 'sdk-live-close-1' },
    );

    const sub = reg.subscribe(sessionId);
    assert.ok(sub, 'subscribe should return a stream');
    const reader = sub!.getReader();
    const decoder = new TextDecoder();

    // Drain all chunks until the stream closes or we time out.
    const deadline = Date.now() + 1000;
    let receivedTerminalSnapshot = false;
    let closed = false;
    while (Date.now() < deadline) {
      const result = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value: undefined }>((resolve) =>
          setTimeout(() => resolve({ done: true, value: undefined }), Math.max(0, deadline - Date.now())),
        ),
      ]);
      if (result.done) {
        closed = true;
        break;
      }
      const text = decoder.decode(result.value, { stream: true });
      if (text.includes('"type":"snapshot"') && text.includes('"phase":"completed"')) {
        receivedTerminalSnapshot = true;
      }
    }

    await reader.cancel().catch(() => {});

    assert.equal(receivedTerminalSnapshot, true, 'terminal snapshot should be delivered');
    assert.equal(closed, true, 'live subscriber should be closed after completion');
  });

  it('interrupt stops the stream', async () => {
    const sessionId = 'sr-interrupt-1';
    reg.register(
      sessionId,
      (ac) => makeAbortableStream(ac.signal),
      { sdkSessionId: 'sdk-interrupt-1' },
    );

    assert.equal(reg.getStatus(sessionId).active, true);

    reg.interrupt(sessionId);
    await new Promise((r) => setTimeout(r, 100));

    assert.equal(reg.getStatus(sessionId).active, false);
    assert.equal(reg.getStatus(sessionId).phase, 'stopped');
  });

  it('waitForCompletion reports stopped when an interrupted stream closes cleanly', async () => {
    const sessionId = 'sr-clean-close-interrupt-1';
    reg.register(
      sessionId,
      (runtimeController) => makeCleanClosingAbortableStream(runtimeController.signal),
      { sdkSessionId: 'sdk-clean-close-interrupt-1' },
    );
    const completion = reg.waitForCompletion(sessionId);

    reg.interrupt(sessionId);

    const terminal = await completion;
    assert.equal(terminal?.phase, 'stopped');
  });

  it('subscribe returns null for unknown session', () => {
    const sub = reg.subscribe('does-not-exist');
    assert.equal(sub, null);
  });

  it('register replaces an existing active stream', async () => {
    const sessionId = 'sr-replace-1';
    reg.register(
      sessionId,
      (ac) => makeAbortableStream(ac.signal),
      { sdkSessionId: 'sdk-replace-1a' },
    );
    assert.equal(reg.getStatus(sessionId).active, true);

    // Re-register with a stream that closes immediately.
    reg.register(
      sessionId,
      () => makeFakeSSEStream(['data: new\n\n']),
      { sdkSessionId: 'sdk-replace-1b' },
    );

    // New stream should be active or completed (fake stream closes instantly).
    const status = reg.getStatus(sessionId);
    assert.ok(status.phase === 'active' || status.phase === 'completed');

    reg.interrupt(sessionId);
  });

  it('getStreamRegistry returns the singleton instance', () => {
    const a = getStreamRegistry();
    const b = getStreamRegistry();
    assert.equal(a, b);
    a.dispose();
  });
});
