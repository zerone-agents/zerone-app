import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { getStreamRegistry } from '@/lib/stream-registry';
import type { AgentRuntimeEvent } from '@/types';

const originalShutdownToken = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
const originalNodeEnv = process.env.NODE_ENV;
const env = process.env as Record<string, string | undefined>;

describe('chat shutdown API', () => {
  beforeEach(() => {
    env.ZERONE_CRON_SHUTDOWN_TOKEN = 'test-shutdown-token';
    getStreamRegistry().dispose();
  });

  afterEach(() => {
    getStreamRegistry().dispose();
    if (originalShutdownToken === undefined) {
      delete env.ZERONE_CRON_SHUTDOWN_TOKEN;
    } else {
      env.ZERONE_CRON_SHUTDOWN_TOKEN = originalShutdownToken;
    }
    if (originalNodeEnv === undefined) {
      delete env.NODE_ENV;
    } else {
      env.NODE_ENV = originalNodeEnv;
    }
  });

  it('rejects requests without the Electron shutdown token', async () => {
    const { POST } = await import('@/app/api/chat/shutdown/route');

    const response = await POST(new Request('http://localhost/api/chat/shutdown', { method: 'POST' }));

    assert.equal(response.status, 401);
  });

  it('allows an unauthenticated loopback shutdown request in development', async () => {
    env.NODE_ENV = 'development';
    const { POST } = await import('@/app/api/chat/shutdown/route');

    const response = await POST(new Request('http://127.0.0.1:3000/api/chat/shutdown', {
      method: 'POST',
    }));

    assert.equal(response.status, 200);
  });

  it('interrupts every active session before returning', async () => {
    const registry = getStreamRegistry();
    registry.register(
      'shutdown-session-a',
      (abortController) => new ReadableStream<AgentRuntimeEvent>({
        start(controller) {
          abortController.signal.addEventListener('abort', () => controller.close(), { once: true });
        },
      }),
      { sdkSessionId: 'sdk-a' },
    );
    registry.register(
      'shutdown-session-b',
      (abortController) => new ReadableStream<AgentRuntimeEvent>({
        start(controller) {
          abortController.signal.addEventListener('abort', () => controller.close(), { once: true });
        },
      }),
      { sdkSessionId: 'sdk-b' },
    );

    const { POST } = await import('@/app/api/chat/shutdown/route');
    const response = await POST(new Request('http://localhost/api/chat/shutdown', {
      method: 'POST',
      headers: { authorization: 'Bearer test-shutdown-token' },
    }));
    const body = await response.json() as { drained: boolean; interruptedSessionIds: string[] };

    assert.equal(response.status, 200);
    assert.equal(body.drained, true);
    assert.deepEqual(body.interruptedSessionIds.sort(), ['shutdown-session-a', 'shutdown-session-b']);
    assert.equal(registry.getStatus('shutdown-session-a').active, false);
    assert.equal(registry.getStatus('shutdown-session-b').active, false);
  });
});
