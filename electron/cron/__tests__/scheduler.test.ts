import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CronStorage } from '../../../../open-agent-sdk-typescript/src/cron/storage';
import type { CronTask } from '../../../../open-agent-sdk-typescript/src/cron/types';

/* eslint-disable @typescript-eslint/no-require-imports */
const { CronScheduler } = require('../scheduler') as typeof import('../scheduler');

type SchedulerInternals = {
  check(): Promise<void>;
  process(task: CronTask, now: number): Promise<void>;
  nextFireAt: Map<string, number>;
  inFlight: Set<string>;
  timer: ReturnType<typeof setInterval> | null;
  stopped: boolean;
};

class MockCronStorage implements CronStorage {
  tasks: CronTask[];
  loadCalls = 0;
  removeCalls: string[][] = [];
  markFiredCalls: Array<{ ids: string[]; firedAt: number }> = [];

  constructor(tasks: CronTask[] = []) {
    this.tasks = cloneTasks(tasks);
  }

  async load(): Promise<CronTask[]> {
    this.loadCalls++;
    return cloneTasks(this.tasks);
  }

  async save(tasks: CronTask[]): Promise<void> {
    this.tasks = cloneTasks(tasks);
  }

  async add(task: Omit<CronTask, 'id' | 'createdAt'>): Promise<string> {
    const id = `task-${this.tasks.length + 1}`;
    this.tasks.push({ ...task, id, createdAt: Date.now() });
    return id;
  }

  async remove(ids: string[]): Promise<void> {
    this.removeCalls.push([...ids]);
    this.tasks = this.tasks.filter((task) => !ids.includes(task.id));
  }

  async markFired(ids: string[], firedAt: number): Promise<void> {
    this.markFiredCalls.push({ ids: [...ids], firedAt });
    this.tasks = this.tasks.map((task) =>
      ids.includes(task.id) ? { ...task, lastFiredAt: firedAt } : task
    );
  }
}

describe('CronScheduler', () => {
  const now = Date.UTC(2026, 0, 1, 12, 0, 0);

  it('does not fire before nextFireAt', async () => {
    const storage = new MockCronStorage([
      task({ id: '00000000-before', createdAt: now, recurring: true }),
    ]);
    const fired: CronTask[] = [];
    const scheduler = new CronScheduler({
      storage,
      onFire: (cronTask: CronTask) => {
        fired.push(cronTask);
      },
    });

    await checkNow(scheduler, now);

    assert.equal(fired.length, 0);
    assert.equal(storage.markFiredCalls.length, 0);
    assert.equal(storage.removeCalls.length, 0);
  });

  it('fires when now is greater than or equal to nextFireAt', async () => {
    const storage = new MockCronStorage([
      task({ id: '00000000-due', createdAt: now - 120_000, recurring: true }),
    ]);
    const fired: CronTask[] = [];
    const scheduler = new CronScheduler({
      storage,
      onFire: (cronTask: CronTask) => {
        fired.push(cronTask);
      },
    });

    await checkNow(scheduler, now);

    assert.deepEqual(
      fired.map((cronTask) => cronTask.id),
      ['00000000-due']
    );
    assert.deepEqual(storage.markFiredCalls, [{ ids: ['00000000-due'], firedAt: now }]);
    assert.equal(storage.tasks[0]?.lastFiredAt, now);
  });

  it('reschedules recurring tasks after firing', async () => {
    const storage = new MockCronStorage([
      task({ id: '00000000-recurring', createdAt: now - 120_000, recurring: true }),
    ]);
    let fireCount = 0;
    const scheduler = new CronScheduler({
      storage,
      onFire: () => {
        fireCount++;
      },
    });
    const schedulerInternals = internals(scheduler);

    await checkNow(scheduler, now);
    await checkNow(scheduler, now);

    assert.equal(fireCount, 1);
    assert.equal(storage.markFiredCalls.length, 1);
    assert.equal(storage.removeCalls.length, 0);
    assert.ok(schedulerInternals.nextFireAt.get('00000000-recurring')! > now);
  });

  it('removes one-shot tasks after firing', async () => {
    const storage = new MockCronStorage([
      task({ id: '00000000-one-shot', createdAt: now - 120_000, recurring: false }),
    ]);
    const fired: CronTask[] = [];
    const scheduler = new CronScheduler({
      storage,
      onFire: (cronTask: CronTask) => {
        fired.push(cronTask);
      },
    });

    await checkNow(scheduler, now);

    assert.deepEqual(
      fired.map((cronTask) => cronTask.id),
      ['00000000-one-shot']
    );
    assert.deepEqual(storage.removeCalls, [['00000000-one-shot']]);
    assert.deepEqual(storage.tasks, []);
  });

  it('auto-expires aged recurring tasks after firing', async () => {
    const storage = new MockCronStorage([
      task({
        id: '00000000-aged',
        createdAt: now - 8 * 24 * 60 * 60 * 1000,
        recurring: true,
        permanent: false,
      }),
    ]);
    let fireCount = 0;
    const scheduler = new CronScheduler({
      storage,
      onFire: () => {
        fireCount++;
      },
    });

    await checkNow(scheduler, now);

    assert.equal(fireCount, 1);
    assert.deepEqual(storage.removeCalls, [['00000000-aged']]);
    assert.equal(storage.markFiredCalls.length, 0);
    assert.deepEqual(storage.tasks, []);
  });

  it('inFlight prevents double-fire', async () => {
    const dueTask = task({ id: '00000000-inflight', createdAt: now - 120_000, recurring: true });
    const storage = new MockCronStorage([dueTask]);
    let fireCount = 0;
    let releaseFire: (() => void) | undefined;
    const scheduler = new CronScheduler({
      storage,
      onFire: async () => {
        fireCount++;
        await new Promise<void>((resolve) => {
          releaseFire = resolve;
        });
      },
    });
    const schedulerInternals = internals(scheduler);

    const firstProcess = schedulerInternals.process(dueTask, now);
    const secondProcess = schedulerInternals.process(dueTask, now);

    await secondProcess;
    assert.equal(fireCount, 1);
    assert.equal(schedulerInternals.inFlight.has('00000000-inflight'), true);

    releaseFire?.();
    await firstProcess;

    assert.equal(fireCount, 1);
    assert.equal(schedulerInternals.inFlight.has('00000000-inflight'), false);
  });

  it('stop() cleans up and prevents pending checks from firing', async () => {
    let resolveLoad: ((tasks: CronTask[]) => void) | undefined;
    const storage: CronStorage = {
      load: async () =>
        new Promise<CronTask[]>((resolve) => {
          resolveLoad = resolve;
        }),
      save: async () => {},
      add: async () => 'unused',
      remove: async () => {},
      markFired: async () => {},
    };
    let fireCount = 0;
    const scheduler = new CronScheduler({
      storage,
      onFire: () => {
        fireCount++;
      },
    });
    const schedulerInternals = internals(scheduler);

    scheduler.start();
    scheduler.stop();
    resolveLoad?.([task({ id: '00000000-stopped', createdAt: now - 120_000 })]);
    await waitForMicrotasks();

    assert.equal(fireCount, 0);
    assert.equal(schedulerInternals.timer, null);
    assert.equal(schedulerInternals.nextFireAt.size, 0);
    assert.equal(schedulerInternals.inFlight.size, 0);
  });

  it('handles an empty task list', async () => {
    const storage = new MockCronStorage();
    let fireCount = 0;
    const scheduler = new CronScheduler({
      storage,
      onFire: () => {
        fireCount++;
      },
    });

    await checkNow(scheduler, now);

    assert.equal(storage.loadCalls, 1);
    assert.equal(fireCount, 0);
    assert.equal(internals(scheduler).nextFireAt.size, 0);
  });

  it('does not mark fired when onFire throws', async () => {
    const storage = new MockCronStorage([
      task({ id: '00000000-fail', createdAt: now - 120_000, recurring: true }),
    ]);
    const scheduler = new CronScheduler({
      storage,
      onFire: () => {
        throw new Error('window closed');
      },
    });
    const schedulerInternals = internals(scheduler);

    await checkNow(scheduler, now);

    assert.equal(storage.markFiredCalls.length, 0);
    assert.equal(storage.removeCalls.length, 0);
    const nextFire = schedulerInternals.nextFireAt.get('00000000-fail');
    assert.ok(nextFire !== undefined && nextFire > now);
  });
});

function internals(scheduler: InstanceType<typeof CronScheduler>): SchedulerInternals {
  return scheduler as unknown as SchedulerInternals;
}

async function checkNow(scheduler: InstanceType<typeof CronScheduler>, now: number): Promise<void> {
  const schedulerInternals = internals(scheduler);
  schedulerInternals.stopped = false;
  await withMockedNow(now, () => schedulerInternals.check());
}

async function withMockedNow<T>(now: number, fn: () => Promise<T>): Promise<T> {
  const originalNow = Date.now;
  Date.now = () => now;

  try {
    return await fn();
  } finally {
    Date.now = originalNow;
  }
}

function task(overrides: Partial<CronTask> = {}): CronTask {
  return {
    id: '00000000-task',
    cron: '* * * * *',
    prompt: 'prompt',
    createdAt: 0,
    recurring: true,
    permanent: false,
    ...overrides,
  };
}

function cloneTasks(tasks: CronTask[]): CronTask[] {
  return tasks.map((cronTask) => ({ ...cronTask }));
}

async function waitForMicrotasks(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}
