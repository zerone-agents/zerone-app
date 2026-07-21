import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { I18nContext } from '../../components/layout/I18nProvider';
import { CronTaskCard } from '../../components/cron/CronTaskCard';
import type { CronExecution, CronRuntimeWebSocketEvent, CronTask } from '../../types';

const originalFetch = globalThis.fetch;
const originalWindow = globalThis.window;
const originalWebSocket = globalThis.WebSocket;

function mockFetchWith(responses: Map<string, (init?: RequestInit) => Response>) {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input);
    for (const [pattern, handler] of responses) {
      if (url.includes(pattern)) return handler(init);
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;
}

class FakeWebSocket {
  static readonly OPEN = 1;
  static instances: FakeWebSocket[] = [];

  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  emit(event: CronRuntimeWebSocketEvent): void {
    this.onmessage?.({ data: JSON.stringify(event) });
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1000, reason: 'test cleanup' });
  }
}

async function useFakeRuntimeSocket() {
  FakeWebSocket.instances = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { electronAPI: { env: { getWebSocketPort: async () => 4321 } } },
  });
  Object.defineProperty(globalThis, 'WebSocket', {
    configurable: true,
    value: FakeWebSocket,
  });

  const cronClient = await freshImport();
  return {
    cronClient,
    socket: async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const socket = FakeWebSocket.instances[0];
      assert.ok(socket, 'runtime WebSocket should be created');
      socket.open();
      return socket;
    },
  };
}

function restoreGlobals() {
  globalThis.fetch = originalFetch;
  FakeWebSocket.instances.at(-1)?.close();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: originalWebSocket });
  FakeWebSocket.instances = [];
}

async function freshImport() {
  const modulePath = require.resolve('../../lib/cron-client');
  delete require.cache[modulePath];
  for (const key of Object.keys(require.cache)) {
    if (key.includes('cron-client')) delete require.cache[key];
  }
  const mod = await import(pathToFileURL(modulePath).href + '?t=' + crypto.randomUUID());
  return mod.cronClient as typeof import('../../lib/cron-client').cronClient;
}

function execution(overrides: Partial<CronExecution> = {}): CronExecution {
  return {
    id: 'execution-1',
    cron_task_id: 'task-1',
    session_id: null,
    prompt: 'prepare report',
    status: 'pending',
    output: null,
    error: null,
    skip_reason: null,
    started_at: '2026-07-20 12:00:00',
    completed_at: null,
    scheduled_fire_time: 123,
    ...overrides,
  };
}

function renderCard(task: CronTask): string {
  const t = (key: string, params?: Record<string, string | number>) => {
    const labels: Record<string, string> = {
      'cron.nextRun': 'Next run',
      'cron.recurring': 'Recurring',
      'cron.oneShot': 'One-shot',
      'cron.dateFormat': '{y}-{m}-{d} {h}:{min}',
    };
    let value = labels[key] ?? key;
    for (const [name, replacement] of Object.entries(params ?? {})) {
      value = value.replace(`{${name}}`, String(replacement));
    }
    return value;
  };

  return renderToStaticMarkup(createElement(
    I18nContext.Provider,
    { value: { locale: 'en', setLocale: () => undefined, t } },
    createElement(CronTaskCard, {
      task,
      onDelete: () => undefined,
      onViewHistory: () => undefined,
      onEdit: () => undefined,
      onFireNow: () => undefined,
      onToggle: () => undefined,
    }),
  ));
}

describe('cronClient HTTP/WebSocket client', () => {
  afterEach(restoreGlobals);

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

  describe('runtime events', () => {
    it('signals cron clients after the initial WebSocket open and a reconnect', async () => {
      const { cronClient, socket } = await useFakeRuntimeSocket();
      let connectionEvents = 0;
      const unsubscribe = cronClient.onRuntimeConnected(() => { connectionEvents += 1; });
      try {
        const initialSocket = await socket();
        assert.equal(connectionEvents, 1);

        initialSocket.close();
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        const reconnectedSocket = FakeWebSocket.instances[1];
        assert.ok(reconnectedSocket, 'runtime WebSocket should reconnect');
        reconnectedSocket.open();

        assert.equal(connectionEvents, 2);
      } finally {
        unsubscribe();
      }
    });

    it('refreshes task state after a cron.task.changed event', async () => {
      const { cronClient, socket } = await useFakeRuntimeSocket();
      let reloadCalls = 0;
      const unsubscribe = cronClient.onChanged(() => { reloadCalls += 1; });
      try {
        const ws = await socket();

        ws.emit({
          type: 'cron.task.changed',
          payload: { id: 'task-1', cron: '* * * * *', prompt: 'run', createdAt: 1, recurring: true },
        });

        assert.equal(reloadCalls, 1);
      } finally {
        unsubscribe();
      }
    });

    it('maps cron.execution.changed payloads to the existing callback shape', async () => {
      const { cronClient, socket } = await useFakeRuntimeSocket();
      const received: Array<{ cronTaskId: string; executionId: string; status: string }> = [];
      const unsubscribe = cronClient.onExecutionUpdated((event) => received.push(event));
      try {
        const ws = await socket();

        ws.emit({ type: 'cron.execution.changed', payload: execution({ status: 'succeeded' }) });

        assert.deepEqual(received, [{
          cronTaskId: 'task-1',
          executionId: 'execution-1',
          status: 'succeeded',
        }]);
      } finally {
        unsubscribe();
      }
    });

    it('preserves fire notifications for pending execution events only', async () => {
      const { cronClient, socket } = await useFakeRuntimeSocket();
      const fired: CronTask[] = [];
      const unsubscribe = cronClient.onFire((task) => fired.push(task));
      try {
        const ws = await socket();
        const pendingExecution = {
          ...execution(),
          name: 'Daily report',
        } as CronExecution & { name: string };

        ws.emit({ type: 'cron.execution.changed', payload: pendingExecution });
        ws.emit({ type: 'cron.execution.changed', payload: execution({ status: 'running' }) });

        assert.equal(fired.length, 1);
        assert.equal(fired[0]?.id, 'task-1');
        assert.equal(fired[0]?.name, 'Daily report');
        assert.equal(fired[0]?.prompt, 'prepare report');
      } finally {
        unsubscribe();
      }
    });
  });

  describe('getExecutions()', () => {
    it('fetches GET /api/cron/executions and returns executions with total', async () => {
      const executions = [{ id: 'e1', status: 'succeeded' }];
      mockFetchWith(new Map([
        ['/api/cron/executions', () => new Response(JSON.stringify({ executions, total: 5 }), { headers: { 'Content-Type': 'application/json' } })],
      ]));
      const cronClient = await freshImport();

      const result = await cronClient.getExecutions('task-1', 10, 0);
      assert.deepEqual(result, { executions, total: 5 });
    });

    it('sends unread and date filters to the server', async () => {
      let requestedUrl = '';
      globalThis.fetch = (async (input: string | URL | Request) => {
        requestedUrl = String(input);
        return new Response(JSON.stringify({ executions: [], total: 0 }), { headers: { 'Content-Type': 'application/json' } });
      }) as typeof fetch;
      const cronClient = await freshImport();

      await cronClient.getExecutions('task-1', 10, 20, true, '2026/07/21');

      assert.match(requestedUrl, /unreadOnly=true/);
      assert.match(requestedUrl, /date=2026-07-21/);
      assert.match(requestedUrl, /offset=20/);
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

describe('CronTaskCard server snapshot fields', () => {
  it('uses server supplied nextRunAt instead of recalculating in the card', () => {
    const html = renderCard({
      id: 'task-1',
      cron: 'not client parseable',
      prompt: 'prepare report',
      createdAt: 1,
      recurring: true,
      nextRunAt: 1_789_876_543_210,
    });

    assert.match(html, /Next run/);
    assert.match(html, /2026-/);
  });

  it('shows validation errors as disabled without a next-run time', () => {
    const html = renderCard({
      id: 'task-1',
      cron: 'bad expression',
      prompt: 'prepare report',
      createdAt: 1,
      recurring: true,
      enabled: true,
      nextRunAt: 1_789_876_543_210,
      validationError: 'Invalid cron expression',
    });

    assert.match(html, /Invalid cron expression/);
    assert.doesNotMatch(html, /Next run/);
    assert.match(html, /<button[^>]+role="switch"[^>]+disabled=""/);
  });
});
