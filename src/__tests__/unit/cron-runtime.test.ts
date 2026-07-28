import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CronStorage, CronTask } from '@zerone-agent/open-agent-sdk';
import { register } from '@/instrumentation';
import {
  isDreamSchedulerRunning,
  isMemorySummarySchedulerRunning,
  stopDreamScheduler,
  stopMemorySummaryScheduler,
} from '@/lib/agent-client';
import {
  closeDb,
  createCronExecution,
  getCronExecution,
  getDb,
} from '@/lib/db';
import { getCronRuntime } from '@/lib/cron/cron-runtime';
import { CronRuntime } from '@/lib/cron/cron-runtime';
import { CronScheduler } from '@/lib/cron/cron-scheduler';
import {
  cleanupClient,
  handleWebSocketMessage,
  registerClient,
} from '@/lib/ws-server';
import type { WebSocket } from 'ws';

const originalDataDir = process.env.ZERONE_DATA_DIR;
let dataDir: string | undefined;

type CronRuntimeGlobal = typeof globalThis & {
  __zerone_cron_runtime__?: CronRuntime;
};

class MockCronStorage implements CronStorage {
  readonly markFiredCalls: Array<{ ids: string[]; firedAt: number }> = [];
  readonly setNextRunAtCalls: Array<{ id: string; nextRunAt: number | null }> = [];

  constructor(public tasks: CronTask[]) {}

  async load(): Promise<CronTask[]> {
    return this.tasks.map((task) => ({ ...task }));
  }

  async save(tasks: CronTask[]): Promise<void> {
    this.tasks = tasks.map((task) => ({ ...task }));
  }

  async add(task: Omit<CronTask, 'id' | 'createdAt'>): Promise<string> {
    const id = `task-${this.tasks.length + 1}`;
    this.tasks.push({ ...task, id, createdAt: Date.now() });
    return id;
  }

  async remove(ids: string[]): Promise<void> {
    this.tasks = this.tasks.filter((task) => !ids.includes(task.id));
  }

  async markFired(ids: string[], firedAt: number): Promise<void> {
    this.markFiredCalls.push({ ids: [...ids], firedAt });
    this.tasks = this.tasks.map((task) =>
      ids.includes(task.id) ? { ...task, lastFiredAt: firedAt } : task
    );
  }

  async setNextRunAt(id: string, nextRunAt: number | null): Promise<void> {
    this.setNextRunAtCalls.push({ id, nextRunAt });
    this.tasks = this.tasks.map((task) =>
      task.id === id ? { ...task, nextRunAt } : task
    );
  }
}

beforeEach(() => {
  closeDb();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-cron-runtime-'));
  process.env.ZERONE_DATA_DIR = dataDir;
  delete (globalThis as CronRuntimeGlobal).__zerone_cron_runtime__;
});

afterEach(async () => {
  stopMemorySummaryScheduler();
  stopDreamScheduler();
  const runtime = (globalThis as CronRuntimeGlobal).__zerone_cron_runtime__;
  await runtime?.stop({ drainMs: 0 });
  closeDb();
  delete (globalThis as CronRuntimeGlobal).__zerone_cron_runtime__;
  if (dataDir) {
    fs.rmSync(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
  if (originalDataDir === undefined) delete process.env.ZERONE_DATA_DIR;
  else process.env.ZERONE_DATA_DIR = originalDataDir;
});

describe('Cron runtime', () => {
  it('does not wait for Cron initialization before instrumentation finishes registering', async () => {
    const previousPort = process.env.ZERONE_WS_PORT;
    const previousRuntime = process.env.NEXT_RUNTIME;
    process.env.ZERONE_WS_PORT = '0';
    process.env.NEXT_RUNTIME = 'nodejs';

    const runtime = getCronRuntime();
    const originalStart = runtime.start.bind(runtime);
    let releaseStart: (() => void) | null = null;
    let markStartCalled: (() => void) | null = null;
    const startCalled = new Promise<void>((resolve) => { markStartCalled = resolve; });
    runtime.start = () => new Promise<void>((resolve) => {
      releaseStart = resolve;
      markStartCalled?.();
    });

    try {
      let settled = false;
      const registration = register().then(() => { settled = true; });
      await startCalled;
      await new Promise((resolve) => setImmediate(resolve));

      assert.equal(settled, true);
      const release = releaseStart as (() => void) | null;
      assert.ok(release);
      release();
      await registration;
      assert.equal(settled, true);
      assert.equal(isMemorySummarySchedulerRunning(), true);
      assert.equal(isDreamSchedulerRunning(), true);
    } finally {
      runtime.start = originalStart;
      if (previousPort === undefined) delete process.env.ZERONE_WS_PORT;
      else process.env.ZERONE_WS_PORT = previousPort;
      if (previousRuntime === undefined) delete process.env.NEXT_RUNTIME;
      else process.env.NEXT_RUNTIME = previousRuntime;
    }
  });

  it('submits at most one overdue execution after a delayed check', async () => {
    const wakeAt = Date.UTC(2026, 0, 1, 12, 10, 0);
    const expectedDueAt = Date.UTC(2026, 0, 1, 12, 1, 0);
    const storage = new MockCronStorage([{
      id: '00000000-overdue',
      cron: '* * * * *',
      prompt: 'run',
      createdAt: Date.UTC(2026, 0, 1, 12, 0, 0),
      recurring: true,

    }]);
    const submitted: Array<{ taskId: string; scheduledFireTime: number }> = [];
    const scheduler = new CronScheduler({
      storage,
      onDue: async (task, scheduledFireTime) => {
        submitted.push({ taskId: task.id, scheduledFireTime });
      },
    });

    await checkNow(scheduler, wakeAt);

    assert.equal(submitted.length, 1);
    assert.equal(submitted[0]?.scheduledFireTime, expectedDueAt);
    assert.deepEqual(storage.markFiredCalls, [{ ids: ['00000000-overdue'], firedAt: wakeAt }]);
  });

  it('persists the scheduler-calculated next run while loading tasks', async () => {
    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const storage = new MockCronStorage([{
      id: '00000000-future',
      cron: '0 0 * * *',
      prompt: 'run later',
      createdAt: now,
      recurring: true,

    }]);
    const scheduler = new CronScheduler({ storage, onDue: async () => {} });

    await checkNow(scheduler, now);

    assert.equal(storage.setNextRunAtCalls.length, 1);
    assert.equal(storage.setNextRunAtCalls[0]?.id, '00000000-future');
    assert.equal(typeof storage.setNextRunAtCalls[0]?.nextRunAt, 'number');
    assert.ok((storage.setNextRunAtCalls[0]?.nextRunAt ?? 0) > now);
  });

  it('publishes recurring reschedules regardless of task age', async () => {
    const now = Date.UTC(2026, 0, 8, 12, 0, 0);
    const recurring = {
      id: '00000000-recurring',
      cron: '* * * * *',
      prompt: 'keep running',
      createdAt: now - 120_000,
      recurring: true,

    } satisfies CronTask;
    const aged = {
      id: '00000000-aged',
      cron: '* * * * *',
      prompt: 'keep running after seven days',
      createdAt: now - 8 * 24 * 60 * 60 * 1000,
      recurring: true,

    } satisfies CronTask;
    const storage = new MockCronStorage([recurring, aged]);
    const changed: CronTask[] = [];
    const scheduler = new CronScheduler({
      storage,
      onDue: async () => {},
      onTaskChanged: (task: CronTask) => changed.push(task),
    } as ConstructorParameters<typeof CronScheduler>[0]);

    await checkNow(scheduler, now);

    const recurringDelta = changed.find((task) => task.id === recurring.id) as
      | (CronTask & { nextRunAt?: number | null })
      | undefined;
    assert.equal(recurringDelta?.lastFiredAt, now);
    assert.equal(typeof recurringDelta?.nextRunAt, 'number');
    const agedDelta = changed.find((task) => task.id === aged.id) as
      | (CronTask & { nextRunAt?: number | null })
      | undefined;
    assert.equal(agedDelta?.lastFiredAt, now);
    assert.equal(typeof agedDelta?.nextRunAt, 'number');
    assert.equal(storage.tasks.some((task) => task.id === aged.id), true);
  });

  it('recovers active executions and disables invalid persisted tasks on startup', async () => {
    const runtime = new CronRuntime();
    const taskId = await runtime.storage.add({
      cron: 'not a cron',
      prompt: 'invalid task',
      recurring: true,

    });
    const executionId = createCronExecution(taskId, null, 'active task');

    try {
      await runtime.start();

      const task = (await runtime.storage.load()).find((candidate) => candidate.id === taskId);
      const row = getDb().prepare(
        'SELECT validation_error FROM cron_tasks WHERE id = ?'
      ).get(taskId) as { validation_error: string | null };
      assert.equal(getCronExecution(executionId)?.status, 'interrupted');
      assert.equal((task as CronTask & { enabled?: boolean }).enabled, false);
      assert.match(row.validation_error ?? '', /Invalid cron expression/);
    } finally {
      await runtime.stop({ drainMs: 0 });
    }
  });

  it('publishes execution deltas through the runtime WebSocket', async () => {
    const sent: string[] = [];
    const ws = {
      readyState: 1,
      send: (data: string) => sent.push(data),
      on: () => undefined,
      terminate: () => undefined,
      close: () => undefined,
    } as unknown as WebSocket;
    registerClient(ws);
    handleWebSocketMessage(ws, { type: 'subscribe', topic: 'cron' });
    const runtime = new CronRuntime({
      executor: async () => ({ output: 'done' }),
    });

    try {
      await runtime.start();
      const taskId = await runtime.storage.add({
        cron: '* * * * *',
        prompt: 'publish me',
        recurring: true,

      });
      const task = (await runtime.storage.load()).find((candidate) => candidate.id === taskId)!;

      await runtime.submit(task, 1_000);
      await new Promise<void>((resolve) => setImmediate(resolve));

      const messages = sent.map((message) => JSON.parse(message));
      assert.equal(messages.some((message) =>
        message.type === 'cron.execution.changed'
        && message.payload.cron_task_id === taskId
        && message.payload.status === 'succeeded'
      ), true);
    } finally {
      cleanupClient(ws);
      await runtime.stop({ drainMs: 0 });
    }
  });

  it('rejects a late manual submission once runtime shutdown begins', async () => {
    let executionCalls = 0;
    const runtime = new CronRuntime({
      executor: async () => {
        executionCalls += 1;
        return { output: 'done' };
      },
    });
    await runtime.start();
    const taskId = await runtime.storage.add({
      cron: '0 0 * * *',
      prompt: 'run after restart',
      recurring: true,

    });
    const task = (await runtime.storage.load()).find((candidate) => candidate.id === taskId)!;

    try {
      const callsBeforeShutdown = executionCalls;
      const stopping = runtime.stop({ drainMs: 0 });
      await assert.rejects(
        runtime.submit(task, 1_000),
        /shutting down/i,
      );
      await stopping;

      assert.equal(runtime.isStarted(), false);
      assert.equal(executionCalls, callsBeforeShutdown);
    } finally {
      await runtime.stop({ drainMs: 0 });
    }
  });

  it('stops scheduling before aborting active work during runtime shutdown', async () => {
    const events: string[] = [];
    const runtime = new CronRuntime({
      executor: async (_task, _executionId, signal) => {
        signal.addEventListener('abort', () => events.push('executor.abort'), { once: true });
        return new Promise(() => {});
      },
      publish: (event) => {
        if (event.status === 'interrupted') events.push('execution.interrupted');
      },
    });
    await runtime.start();
    const taskId = await runtime.storage.add({
      cron: '0 0 * * *',
      prompt: 'keep running until shutdown',
      recurring: true,

    });
    const task = (await runtime.storage.load()).find((candidate) => candidate.id === taskId)!;
    const internals = runtime as unknown as {
      scheduler: { stop(): void };
    };
    const originalSchedulerStop = internals.scheduler.stop.bind(internals.scheduler);
    internals.scheduler.stop = () => {
      events.push('scheduler.stop');
      originalSchedulerStop();
    };

    await runtime.submit(task, 1_000);
    await runtime.stop({ drainMs: 0 });

    assert.deepEqual(events, ['scheduler.stop', 'executor.abort', 'execution.interrupted']);
  });

  it('does not schedule another timer when wake is called during a check', async () => {
    const scheduler = new CronScheduler({
      storage: new MockCronStorage([]),
      onDue: async () => {},
    });
    const internals = scheduler as unknown as SchedulerInternals;
    internals.stopped = false;
    internals.checking = true;
    let timerCalls = 0;
    const originalSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((() => {
      timerCalls += 1;
      return { unref() {} };
    }) as unknown) as typeof setTimeout;

    try {
      scheduler.wake();
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(timerCalls, 0);
    } finally {
      internals.stopped = true;
      internals.checking = false;
      globalThis.setTimeout = originalSetTimeout;
    }
  });

  it('waits for an active scheduler check to quiesce before stop resolves', async () => {
    let releaseLoad!: (tasks: CronTask[]) => void;
    let loadingStarted!: () => void;
    const loadStarted = new Promise<void>((resolve) => {
      loadingStarted = resolve;
    });
    const storage = new MockCronStorage([]);
    storage.load = async () => {
      loadingStarted();
      return new Promise<CronTask[]>((resolve) => {
        releaseLoad = resolve;
      });
    };
    const scheduler = new CronScheduler({ storage, onDue: async () => {} });

    const starting = scheduler.start();
    await loadStarted;
    let stopResolved = false;
    const stopping = Promise.resolve(scheduler.stop()).then(() => {
      stopResolved = true;
    });
    await Promise.resolve();

    assert.equal(stopResolved, false);
    releaseLoad([]);
    await starting;
    await stopping;
  });
});

type SchedulerInternals = {
  check(): Promise<void>;
  stopped: boolean;
  checking: boolean;
};

async function checkNow(scheduler: CronScheduler, now: number): Promise<void> {
  const internals = scheduler as unknown as SchedulerInternals;
  internals.stopped = false;
  const originalNow = Date.now;
  Date.now = () => now;

  try {
    await internals.check();
  } finally {
    Date.now = originalNow;
  }
}
