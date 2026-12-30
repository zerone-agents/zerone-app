import { registerNativeFixtureSessions } from './native-session-fixture';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { getStreamRegistry } from '@/lib/stream-registry';
import type { AgentRuntimeEvent } from '@/types';
import { getDb, StreamGenerationStore } from '@/lib/db';
import { collectStreamResponse } from '@/app/api/chat/_stream-collector';
import { deletePendingCollect, getPendingCollect, getPendingCollects, setPendingCollect } from '@/lib/pending-collects';
import { resetShutdownGateForTests } from '@/lib/shutdown-gate';
import { createAppSessionRuntime } from '@/lib/session-store/runtime';
import { appendSessionMessage } from '@/lib/session-store/operations';

const originalShutdownToken = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
const originalNodeEnv = process.env.NODE_ENV;
const env = process.env as Record<string, string | undefined>;

describe('chat shutdown API', () => {
  it('retains other pending generations when one collector completes', () => {
    const sessionId = crypto.randomUUID();
    const first = Promise.resolve(); const second = Promise.resolve();
    setPendingCollect(sessionId, first); setPendingCollect(sessionId, second);
    try {
      deletePendingCollect(sessionId, first);
      assert.deepEqual(getPendingCollects([sessionId]), [second]);
      assert.ok(getPendingCollects().includes(second));
    } finally { deletePendingCollect(sessionId); }
  });

  it('does not report a rejected collector as drained', async () => {
    const { POST } = await import('@/app/api/chat/shutdown/route');
    const sessionId = crypto.randomUUID();
    const failed = Promise.reject(new Error('collector failed'));
    setPendingCollect(sessionId, failed);
    try {
      const response = await POST(new Request('http://localhost/api/chat/shutdown', {
        method: 'POST', headers: { authorization: 'Bearer test-shutdown-token' },
      }));
      assert.equal((await response.json()).drained, false);
    } finally { deletePendingCollect(sessionId, failed); }
  });
  for (const eventType of ['text', 'compact'] as const) {
    for (const recover of [true, false]) it(`waits for terminal ${eventType} persistence (recover=${recover})`, async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const { POST } = await import('@/app/api/chat/shutdown/route');
      const db = getDb(); const sessionId = crypto.randomUUID();
      db.prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
      registerNativeFixtureSessions(db);
      db.exec("UPDATE sdk_store_control SET cutover_state='active'");
      const store = new StreamGenerationStore(db);
      const { collectorStream, generation } = getStreamRegistry().register(sessionId, (_abort,generationId) => new ReadableStream<AgentRuntimeEvent>({
        async start(controller) {
          try {
            const runtime=await createAppSessionRuntime(sessionId,generationId);
            const sid=runtime.agentOptions.sessionId!;
            try {
              await runtime.run(()=>appendSessionMessage(runtime.store,runtime.coordinator,{appSessionId:sessionId,sessionId:sid,rootSessionId:sid},{role:'assistant',content:'durable SDK result'},true));
            } finally {await runtime.close();}
            controller.enqueue({ type: eventType, data: eventType === 'text' ? 'unsaved answer' : JSON.stringify({ phase: 'end', summary: 'summary' }) });
            controller.close();
          } catch(error){controller.error(error);}
        },
      }), { sdkSessionId: '', lifecycle: store });
      let unavailable=true;
      const prepare=db.prepare;
      t.mock.method(db,'prepare',function(sql:string){
        if(unavailable&&sql.startsWith('UPDATE stream_generations SET state=')&&sql.includes('commit_token=')) throw Object.assign(new Error('simulated SQLite busy'),{code:'SQLITE_BUSY'});
        return prepare.call(db,sql);
      });
      const collecting = collectStreamResponse(collectorStream, sessionId, {}, undefined, generation);
      let replied = false;
      try {
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.deepEqual(getStreamRegistry().getActiveSessionIds(), []);
        assert.equal(store.readPersistedGeneration(sessionId, generation.generationId), null);
        const shutdown = POST(new Request('http://localhost/api/chat/shutdown', {
          method: 'POST', headers: { authorization: 'Bearer test-shutdown-token' },
        })).then(response => { replied = true; return response; });
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(replied, false, 'terminal-but-unsaved collector must delay shutdown');
        if (recover) unavailable=false;
        t.mock.timers.tick(recover ? 1000 : 4000);
        const body = await (await shutdown).json();
        assert.equal(body.drained, recover);
        if (recover) {
          assert.ok(store.readPersistedGeneration(sessionId, generation.generationId));
          assert.equal(getPendingCollect(sessionId), undefined);
        } else {
          assert.equal(store.readPersistedGeneration(sessionId, generation.generationId), null);
          assert.ok(getPendingCollect(sessionId));
        }
      } finally {
        unavailable=false;
        t.mock.timers.tick(30000);
        await collecting;
      }
    });
  }
  beforeEach(() => {
    resetShutdownGateForTests();
    env.ZERONE_CRON_SHUTDOWN_TOKEN = 'test-shutdown-token';
    getStreamRegistry().dispose();
  });

  afterEach(() => {
    resetShutdownGateForTests();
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
