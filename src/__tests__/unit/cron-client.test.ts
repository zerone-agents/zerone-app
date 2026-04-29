import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

// ── Mock infrastructure ──

type FetchMock = (input: string, init?: RequestInit) => Promise<Response>;

const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;

function mockFetchWith(responses: Map<string, (init?: RequestInit) => Response>) {
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input);
    for (const [pattern, handler] of responses) {
      if (url.includes(pattern)) return handler(init);
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;
}

function restoreFetch() {
  globalThis.fetch = originalFetch;
}

class MockEventSource {
  url: string;
  private listeners = new Map<string, Set<(event: Event) => void>>();
  static instance: MockEventSource | null = null;

  constructor(url: string) {
    this.url = url;
    MockEventSource.instance = this;
  }

  addEventListener(event: string, listener: (event: Event) => void) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)!.add(listener);
  }

  removeEventListener(event: string, listener: (event: Event) => void) {
    this.listeners.get(event)?.delete(listener);
  }

  close() {
    MockEventSource.instance = null;
  }

  emit(event: string, data: unknown) {
    const listeners = this.listeners.get(event);
    if (!listeners) return;
    const messageEvent = new MessageEvent('message', { data: JSON.stringify(data) });
    for (const listener of listeners) listener(messageEvent);
  }

  emitRaw(event: string) {
    const listeners = this.listeners.get(event);
    if (!listeners) return;
    for (const listener of listeners) listener(new Event(event));
  }
}

function mockEventSource() {
  // @ts-expect-error -- test mock
  globalThis.EventSource = MockEventSource;
  MockEventSource.instance = null;
}

function restoreEventSource() {
  globalThis.EventSource = originalEventSource;
  MockEventSource.instance = null;
}

// Force re-import of cron-client to reset module-level state (sharedEs, refCount)
async function freshImport() {
  const modulePath = require.resolve('../../lib/cron-client');
  delete require.cache[modulePath];
  // Also bust URL-based cache entries that tsx may have added
  for (const key of Object.keys(require.cache)) {
    if (key.includes('cron-client')) delete require.cache[key];
  }
  const mod = await import(pathToFileURL(modulePath).href + '?t=' + Date.now());
  return mod.cronClient as typeof import('../../lib/cron-client').cronClient;
}

// ── Tests ──

describe('cronClient HTTP/SSE client', () => {

  afterEach(() => {
    restoreFetch();
    restoreEventSource();
  });

  describe('list()', () => {
    it('fetches GET /api/cron and returns task array', async () => {
      const tasks = [
        { id: 't1', cron: '*/5 * * * *', prompt: 'hello', createdAt: 1704067200000, recurring: true },
      ];
      mockFetchWith(new Map([
        ['/api/cron', () => new Response(JSON.stringify(tasks), { headers: { 'Content-Type': 'application/json' } })],
      ]));
      const cronClient = await freshImport();
      const result = await cronClient.list();
      assert.deepEqual(result, tasks);
    });
  });

  describe('create()', () => {
    it('POSTs to /api/cron and returns the id', async () => {
      let receivedBody: unknown = null;
      mockFetchWith(new Map([
        ['/api/cron', (init) => {
          receivedBody = init?.body ? JSON.parse(init.body as string) : null;
          return new Response(JSON.stringify({ id: 'new-id' }), { headers: { 'Content-Type': 'application/json' } });
        }],
      ]));
      const cronClient = await freshImport();

      const id = await cronClient.create({ cron: '0 * * * *', prompt: 'hourly', recurring: true });
      assert.equal(id, 'new-id');
      assert.ok(receivedBody);
      assert.equal((receivedBody as Record<string, unknown>).cron, '0 * * * *');
    });
  });

  describe('delete()', () => {
    it('sends DELETE to /api/cron?id=xxx', async () => {
      let calledUrl = '';
      mockFetchWith(new Map([
        ['/api/cron?', () => {
          calledUrl = 'called';
          return new Response(null, { status: 200 });
        }],
      ]));
      const cronClient = await freshImport();

      await cronClient.delete('task-42');
      assert.equal(calledUrl, 'called');
    });
  });

  describe('onFire()', () => {
    it('subscribes to cron:execution-updated SSE and fires for pending status', async () => {
      mockEventSource();
      const cronClient = await freshImport();

      let fired = false;
      const unsub = cronClient.onFire((task) => {
        fired = true;
        assert.equal(task.id, 'task-1');
      });

      assert.ok(MockEventSource.instance, 'EventSource should be created');
      MockEventSource.instance!.emit('cron:execution-updated', {
        cronTaskId: 'task-1',
        status: 'pending',
      });
      assert.equal(fired, true);
      unsub();
    });

    it('does not fire callback for non-pending status', async () => {
      mockEventSource();
      const cronClient = await freshImport();

      let fired = false;
      const unsub = cronClient.onFire(() => { fired = true; });

      MockEventSource.instance!.emit('cron:execution-updated', {
        cronTaskId: 'task-1',
        status: 'running',
      });
      assert.equal(fired, false);
      unsub();
    });

    it('unsubscribe removes the listener', async () => {
      mockEventSource();
      const cronClient = await freshImport();

      let count = 0;
      const unsub = cronClient.onFire(() => { count++; });

      const es = MockEventSource.instance!;
      es.emit('cron:execution-updated', {
        cronTaskId: 'task-1', status: 'pending',
      });
      assert.equal(count, 1);

      unsub();

      es.emit('cron:execution-updated', {
        cronTaskId: 'task-1', status: 'pending',
      });
      assert.equal(count, 1, 'should not fire after unsubscribe');
    });
  });

  describe('onChanged()', () => {
    it('subscribes to cron:tasks-changed SSE event', async () => {
      mockEventSource();
      const cronClient = await freshImport();

      let called = false;
      const unsub = cronClient.onChanged(() => { called = true; });

      MockEventSource.instance!.emitRaw('cron:tasks-changed');
      assert.equal(called, true);
      unsub();
    });
  });

  describe('getExecutions()', () => {
    it('fetches GET /api/cron/executions and returns the array', async () => {
      const executions = [{ id: 'e1', status: 'succeeded' }];
      mockFetchWith(new Map([
        ['/api/cron/executions', () => new Response(JSON.stringify({ executions }), { headers: { 'Content-Type': 'application/json' } })],
      ]));
      const cronClient = await freshImport();

      const result = await cronClient.getExecutions('task-1', 10, 0);
      assert.deepEqual(result, executions as unknown as typeof result);
    });
  });

  describe('deleteExecution()', () => {
    it('sends DELETE to /api/cron/executions/:id', async () => {
      let called = false;
      mockFetchWith(new Map([
        ['/api/cron/executions/test-id', () => {
          called = true;
          return new Response(null, { status: 200 });
        }],
      ]));
      const cronClient = await freshImport();

      await cronClient.deleteExecution('test-id');
      assert.equal(called, true);
    });
  });
});
