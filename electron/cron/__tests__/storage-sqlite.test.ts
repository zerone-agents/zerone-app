import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import type { CronTask } from '@zerone-agent/open-agent-sdk';

/* eslint-disable @typescript-eslint/no-require-imports */
const { SqliteCronStorage } = require('../storage-sqlite') as typeof import('../storage-sqlite');

describe('SqliteCronStorage', () => {
  let db: Database.Database;
  let storage: InstanceType<typeof SqliteCronStorage>;

  beforeEach(() => {
    db = new Database(':memory:');
    storage = new SqliteCronStorage(db);
  });

  afterEach(() => {
    db.close();
  });

  it('creates the cron_tasks table on construction', () => {
    const table = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'cron_tasks'")
      .get() as { name: string } | undefined;

    assert.equal(table?.name, 'cron_tasks');

    const columns = db.prepare('PRAGMA table_info(cron_tasks)').all() as Array<{ name: string }>;
    assert.deepEqual(
      columns.map((column) => column.name),
      ['id', 'cron', 'prompt', 'created_at', 'last_fired_at', 'recurring', 'permanent', 'agent_id']
    );
  });

  it('adds a task and returns its generated ID', async () => {
    const originalNow = Date.now;
    Date.now = () => 1_775_000_000_000;

    try {
      const id = await storage.add({
        cron: '*/5 * * * *',
        prompt: 'check status',
        recurring: true,
        permanent: false,
      });

      assert.match(id, /^[0-9a-f-]{36}$/);

      const row = db.prepare('SELECT * FROM cron_tasks WHERE id = ?').get(id) as {
        id: string;
        cron: string;
        prompt: string;
        created_at: number;
        last_fired_at: number | null;
        recurring: number;
        permanent: number;
      };

      assert.deepEqual(row, {
        id,
        cron: '*/5 * * * *',
        prompt: 'check status',
        created_at: 1_775_000_000_000,
        last_fired_at: null,
        recurring: 1,
        permanent: 0,
      });
    } finally {
      Date.now = originalNow;
    }
  });

  it('loads all tasks ordered by creation time', async () => {
    const tasks: CronTask[] = [
      {
        id: 'task-newer',
        cron: '0 10 * * *',
        prompt: 'newer',
        createdAt: 300,
        lastFiredAt: undefined,
        recurring: true,
        permanent: false,
      },
      {
        id: 'task-older',
        cron: '0 9 * * *',
        prompt: 'older',
        createdAt: 100,
        lastFiredAt: 150,
        recurring: false,
        permanent: true,
      },
    ];

    await storage.save(tasks);

    assert.deepEqual(await storage.load(), [tasks[1], tasks[0]]);
  });

  it('removes tasks by ID', async () => {
    await storage.save([
      task({ id: 'task-1', createdAt: 100 }),
      task({ id: 'task-2', createdAt: 200 }),
      task({ id: 'task-3', createdAt: 300 }),
    ]);

    await storage.remove(['task-2']);

    assert.deepEqual(
      (await storage.load()).map((storedTask) => storedTask.id),
      ['task-1', 'task-3']
    );
  });

  it('markFired updates lastFiredAt', async () => {
    await storage.save([task({ id: 'task-1', createdAt: 100 })]);

    await storage.markFired(['task-1'], 1_775_000_100_000);

    const [storedTask] = await storage.load();
    assert.equal(storedTask?.lastFiredAt, 1_775_000_100_000);
  });

  it('creates a recurring task with recurring=1', async () => {
    const id = await storage.add({
      cron: '0 8 * * *',
      prompt: 'daily news',
      recurring: true,
      permanent: false,
    });

    const row = db.prepare('SELECT recurring, permanent FROM cron_tasks WHERE id = ?').get(id) as {
      recurring: number;
      permanent: number;
    };

    assert.equal(row.recurring, 1);
    assert.equal(row.permanent, 0);
  });

  it('creates a one-shot task with recurring=0', async () => {
    const id = await storage.add({
      cron: '40 8 17 4 *',
      prompt: 'single reminder',
      recurring: false,
      permanent: false,
    });

    const row = db.prepare('SELECT recurring, permanent FROM cron_tasks WHERE id = ?').get(id) as {
      recurring: number;
      permanent: number;
    };

    assert.equal(row.recurring, 0);
    assert.equal(row.permanent, 0);
  });

  it('deletes a recurring task', async () => {
    const id = await storage.add({
      cron: '0 8 * * *',
      prompt: 'daily news',
      recurring: true,
      permanent: false,
    });

    await storage.remove([id]);
    const row = db.prepare('SELECT * FROM cron_tasks WHERE id = ?').get(id);
    assert.equal(row, undefined);
  });

  it('deletes a one-shot task', async () => {
    const id = await storage.add({
      cron: '40 8 17 4 *',
      prompt: 'single reminder',
      recurring: false,
      permanent: false,
    });

    await storage.remove([id]);
    const row = db.prepare('SELECT * FROM cron_tasks WHERE id = ?').get(id);
    assert.equal(row, undefined);
  });

  it('returns an empty array when storage is empty', async () => {
    assert.deepEqual(await storage.load(), []);
  });

  it('handles concurrent writes', async () => {
    const ids = await Promise.all(
      Array.from({ length: 25 }, (_, index) =>
        storage.add({
          cron: '*/5 * * * *',
          prompt: `task ${index}`,
          recurring: true,
          permanent: index % 2 === 0,
        })
      )
    );

    const storedTasks = await storage.load();
    assert.equal(storedTasks.length, 25);
    assert.equal(new Set(ids).size, 25);
    assert.deepEqual(
      new Set(storedTasks.map((storedTask) => storedTask.id)),
      new Set(ids)
    );
  });

  it('preserves fields through a save/load cycle', async () => {
    const savedTask: CronTask = {
      id: 'task-preserve',
      cron: '15 8 * * 1-5',
      prompt: 'multi-line prompt\nwith punctuation !@#$%^&*()',
      createdAt: 1_775_000_000_000,
      lastFiredAt: 1_775_000_060_000,
      recurring: false,
      permanent: true,
    };

    await storage.save([savedTask]);

    assert.deepEqual(await storage.load(), [savedTask]);
  });

  it('creates a task WITH agentId and stores it correctly', async () => {
    const id = await storage.add({
      cron: '*/5 * * * *',
      prompt: 'check status',
      recurring: true,
      permanent: false,
      agentId: 'bid',
    });

    const row = db.prepare('SELECT * FROM cron_tasks WHERE id = ?').get(id) as {
      id: string;
      cron: string;
      prompt: string;
      created_at: number;
      last_fired_at: number | null;
      recurring: number;
      permanent: number;
      agent_id: string | null;
    };

    assert.equal(row.agent_id, 'bid');

    const [loadedTask] = await storage.load();
    assert.equal(loadedTask.agentId, 'bid');
  });

  it('creates a task WITHOUT agentId (backward compatibility)', async () => {
    const id = await storage.add({
      cron: '*/10 * * * *',
      prompt: 'backup data',
      recurring: true,
      permanent: false,
    });

    const row = db.prepare('SELECT * FROM cron_tasks WHERE id = ?').get(id) as {
      id: string;
      agent_id: string | null;
    };

    assert.equal(row.agent_id, null);

    const [loadedTask] = await storage.load();
    assert.equal(loadedTask.agentId, undefined);
  });

  it('preserves agentId through save/load cycle', async () => {
    const savedTask: CronTask = {
      id: 'task-agent',
      cron: '15 8 * * 1-5',
      prompt: 'multi-line prompt\nwith punctuation !@#$%^&*()',
      createdAt: 1_775_000_000_000,
      lastFiredAt: 1_775_000_060_000,
      recurring: false,
      permanent: true,
      agentId: 'legal',
    };

    await storage.save([savedTask]);

    const [loadedTask] = await storage.load();
    assert.deepEqual(loadedTask.agentId, 'legal');
  });

  it('loads multiple tasks with different agentIds correctly', async () => {
    const tasks: CronTask[] = [
      {
        id: 'task-bid',
        cron: '0 8 * * *',
        prompt: 'bid task',
        createdAt: 100,
        recurring: true,
        permanent: false,
        agentId: 'bid',
      },
      {
        id: 'task-legal',
        cron: '0 9 * * *',
        prompt: 'legal task',
        createdAt: 200,
        recurring: true,
        permanent: false,
        agentId: 'legal',
      },
      {
        id: 'task-no-agent',
        cron: '0 10 * * *',
        prompt: 'no agent task',
        createdAt: 300,
        recurring: true,
        permanent: false,
      },
    ];

    await storage.save(tasks);

    const loadedTasks = await storage.load();
    assert.deepEqual(loadedTasks.map(t => t.agentId), ['bid', 'legal', undefined]);
    assert.deepEqual(loadedTasks.map(t => t.prompt), ['bid task', 'legal task', 'no agent task']);
  });

  it('supports ALTER TABLE migration - adds agent_id column to existing table', () => {
    // Create a table without agent_id first
    db.exec(`
      CREATE TABLE legacy_cron_tasks (
        id TEXT PRIMARY KEY,
        cron TEXT NOT NULL,
        prompt TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_fired_at INTEGER,
        recurring INTEGER NOT NULL DEFAULT 1,
        permanent INTEGER NOT NULL DEFAULT 0
      )
    `);

    // Now create storage - should add agent_id column
    const legacyStorage = new SqliteCronStorage(db);

    const columns = db.prepare('PRAGMA table_info(cron_tasks)').all() as Array<{ name: string }>;
    const columnNames = columns.map((column) => column.name);

    assert.equal(columnNames.includes('agent_id'), true);
    assert.equal(columnNames.length, 8); // Should have all 8 columns including agent_id

    // Test that old data is still readable
    const id = legacyStorage.add({
      cron: '*/5 * * * *',
      prompt: 'legacy task',
      recurring: true,
      permanent: false,
    });

    const [loadedTask] = await legacyStorage.load();
    assert.equal(loadedTask.id, id);
    assert.equal(loadedTask.prompt, 'legacy task');
    assert.equal(loadedTask.agentId, undefined);
  });
});

function task(overrides: Partial<CronTask>): CronTask {
  return {
    id: 'task',
    cron: '* * * * *',
    prompt: 'prompt',
    createdAt: 0,
    recurring: true,
    permanent: false,
    ...overrides,
  };
}
