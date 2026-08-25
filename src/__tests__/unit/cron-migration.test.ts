import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { CronTask } from '@zerone-agent/agent-sdk';
import type { CronSchedulerStorage } from '../../lib/cron/cron-scheduler';

/* eslint-disable @typescript-eslint/no-require-imports */
const { CronScheduler } = require('../../lib/cron/cron-scheduler') as typeof import('../../lib/cron/cron-scheduler');
const { SqliteCronStorage } = require('../../lib/cron/cron-storage') as typeof import('../../lib/cron/cron-storage');
const {
  closeDb,
  createCronExecution,
  getCronExecution,
  getDb,
  updateCronExecution,
} = require('../../lib/db') as typeof import('../../lib/db');

class MockCronStorage implements CronSchedulerStorage {
  constructor(public tasks: CronTask[] = []) {}

  readonly removeCalls: string[][] = [];
  readonly markFiredCalls: Array<{ ids: string[]; firedAt: number }> = [];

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

afterEach(() => {
  closeDb();
});

describe('CronScheduler migration', () => {
  it('fires due tasks and reschedules them', async () => {
    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const storage = new MockCronStorage([
      createTask({
        id: '00000000-due',
        createdAt: now - 120_000,
      }),
    ]);
    const fired: string[] = [];
    const scheduler = new CronScheduler({
      storage,
      onDue: async (task) => {
        fired.push(task.id);
      },
    });

    await checkNow(scheduler, now);

    assert.deepEqual(fired, ['00000000-due']);
    assert.deepEqual(storage.markFiredCalls, [{ ids: ['00000000-due'], firedAt: now }]);
    assert.equal(storage.removeCalls.length, 0);
  });
});

describe('SqliteCronStorage migration', () => {
  it('saves and loads tasks through getDb()', async () => {
    process.env.ZERONE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-cron-storage-'));
    const storage = new SqliteCronStorage();

    await storage.save([
      {
        id: 'task-2',
        cron: '0 10 * * *',
        prompt: 'newer',
        createdAt: 300,
        lastFiredAt: undefined,

        agentId: 'finance',
        model: 'k3',
        modelSelectionId: 'k3-preview',
        providerId: 'kimi-cn',
      } as CronTask & { model?: string; modelSelectionId?: string; providerId?: string },
      {
        id: 'task-1',
        cron: '0 9 * * *',
        prompt: 'older',
        createdAt: 100,
        lastFiredAt: 150,

        agentId: 'legal',
      },
    ]);

    const tasks = await storage.load();
    const db = getDb();
    const columns = db.prepare('PRAGMA table_info(cron_tasks)').all() as Array<{ name: string }>;

    assert.deepEqual(
      tasks.map((task) => task.id),
      ['task-1', 'task-2']
    );
    assert.equal(tasks[0]?.agentId, 'legal');
    assert.equal((tasks[1] as CronTask & { modelSelectionId?: string }).modelSelectionId, 'k3-preview');
    assert.equal(columns.some((column) => column.name === 'agent_id'), true);
    assert.equal(columns.some((column) => column.name === 'model_selection_id'), true);
  });

  it('removes legacy one-shot tasks instead of rescheduling them', async () => {
    process.env.ZERONE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-cron-storage-'));
    const db = getDb();
    db.exec('ALTER TABLE cron_tasks ADD COLUMN recurring INTEGER NOT NULL DEFAULT 1');
    db.prepare(
      'INSERT INTO cron_tasks (id, cron, prompt, created_at, recurring) VALUES (?, ?, ?, ?, ?)',
    ).run('legacy-one-shot', '0 9 1 1 *', 'old reminder', 100, 0);

    const tasks = await new SqliteCronStorage().load();

    assert.deepEqual(tasks, []);
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS count FROM cron_tasks WHERE id = ?').get('legacy-one-shot') as { count: number }).count,
      0,
    );
  });
});

describe('updateCronExecution migration', () => {
  it('updates session_id on an existing execution', () => {
    process.env.ZERONE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-cron-exec-'));

    const executionId = createCronExecution('cron-task-1', null, 'run task');
    updateCronExecution(executionId, {
      session_id: 'session-123',
      status: 'running',
    });

    const execution = getCronExecution(executionId);

    assert.equal(execution?.session_id, 'session-123');
    assert.equal(execution?.status, 'running');
  });
});

type SchedulerInternals = {
  check(): Promise<void>;
  stopped: boolean;
};

async function checkNow(scheduler: InstanceType<typeof CronScheduler>, now: number): Promise<void> {
  const internals = scheduler as unknown as SchedulerInternals;
  internals.stopped = false;

  await withMockedNow(now, () => internals.check());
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

function createTask(overrides: Partial<CronTask> = {}): CronTask {
  return {
    id: '00000000-task',
    cron: '* * * * *',
    prompt: 'prompt',
    createdAt: 0,

    ...overrides,
  };
}
