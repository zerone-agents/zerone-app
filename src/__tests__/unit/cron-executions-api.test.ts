import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

let tmpDir: string;
const originalDataDir = process.env.ZERONE_DATA_DIR;
const originalCronShutdownToken = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
const cleanupDirs: string[] = [];

process.on('exit', () => {
  for (const dir of cleanupDirs) {
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch { /* ignore on exit */ }
  }
});

/* eslint-disable @typescript-eslint/no-require-imports */
const { closeDb, getDb } = require('../../lib/db') as typeof import('../../lib/db');
const { CronService } = require('../../lib/cron/cron-service') as typeof import('../../lib/cron/cron-service');
const { CronRuntime } = require('../../lib/cron/cron-runtime') as typeof import('../../lib/cron/cron-runtime');

type CronGlobal = typeof globalThis & {
  __zerone_cron_service__?: InstanceType<typeof CronService>;
  __zerone_cron_runtime__?: InstanceType<typeof CronRuntime>;
};

const cronGlobal = globalThis as CronGlobal;
let executorCalls: Array<{ taskId: string; executionId: string }>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function makeRequest(url: string, init?: RequestInit): any {
  const { NextRequest } = require('next/server');
  return new NextRequest(url, init);
}

async function readJson(response: Response) {
  return response.json() as Promise<Record<string, unknown>>;
}

function seedCronTask(id: string, prompt: string) {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS cron_tasks (
      id TEXT PRIMARY KEY,
      cron TEXT NOT NULL,
      prompt TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_fired_at INTEGER,
      agent_id TEXT,
      name TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      model_id TEXT,
      model_selection_id TEXT,
      provider_id TEXT,
      validation_error TEXT,
      next_run_at INTEGER
    )
  `);
  const columns = db.prepare('PRAGMA table_info(cron_tasks)').all() as Array<{ name: string }>;
  if (!columns.some((column) => column.name === 'model_selection_id')) {
    db.exec('ALTER TABLE cron_tasks ADD COLUMN model_selection_id TEXT');
  }
  const existing = db.prepare('SELECT id FROM cron_tasks WHERE id = ?').get(id);
  if (!existing) {
    db.prepare(
      'INSERT INTO cron_tasks (id, cron, prompt, created_at) VALUES (?, ?, ?, ?)'
    ).run(id, '* * * * *', prompt, Date.now());
  }
}

describe('cron execution API routes', () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-cron-api-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    cleanupDirs.push(tmpDir);
    closeDb();
    executorCalls = [];
    const runtime = new CronRuntime({
      executor: async (task, executionId) => {
        executorCalls.push({ taskId: task.id, executionId });
        return { output: '' };
      },
    });
    cronGlobal.__zerone_cron_runtime__ = runtime;
    cronGlobal.__zerone_cron_service__ = new CronService(runtime);
  });

  afterEach(async () => {
    await cronGlobal.__zerone_cron_service__?.stop({ drainMs: 0 });
    delete cronGlobal.__zerone_cron_service__;
    delete cronGlobal.__zerone_cron_runtime__;
    closeDb();
    if (originalDataDir === undefined) {
      delete process.env.ZERONE_DATA_DIR;
    } else {
      process.env.ZERONE_DATA_DIR = originalDataDir;
    }
    if (originalCronShutdownToken === undefined) {
      delete process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
    } else {
      process.env.ZERONE_CRON_SHUTDOWN_TOKEN = originalCronShutdownToken;
    }
  });

  it('creates and lists cron executions for a task', async () => {
    const route = await import('../../app/api/cron/executions/route');

    // Start the scheduler against an empty task set before seeding. Starting it
    // after seeding lets the scheduler's initial check race the manual fireNow
    // below and enqueue a second execution for the same task.
    await cronGlobal.__zerone_cron_service__!.start();
    seedCronTask('cron-task-1', 'Run daily report');

    const missing = await route.GET(makeRequest('http://localhost/api/cron/executions'));
    assert.equal(missing.status, 400);

    const created = await route.POST(
      makeRequest('http://localhost/api/cron/executions', {
        method: 'POST',
        body: JSON.stringify({ cron_task_id: 'cron-task-1' }),
      }),
    );
    assert.equal(created.status, 201);

    const createdBody = await readJson(created);
    assert.equal(createdBody.success, true);
    assert.ok(createdBody.executionId);
    assert.deepEqual(executorCalls, [{ taskId: 'cron-task-1', executionId: createdBody.executionId }]);

    const listed = await route.GET(
      makeRequest('http://localhost/api/cron/executions?cronTaskId=cron-task-1&limit=10&offset=0'),
    );
    assert.equal(listed.status, 200);

    const listedBody = await readJson(listed);
    const executions = listedBody.executions as Array<{ id: string; cron_task_id: string; prompt: string }>;
    assert.equal(executions.length, 1);
    assert.equal(executions[0].cron_task_id, 'cron-task-1');
    assert.equal(executions[0].prompt, 'Run daily report');
    assert.equal(listedBody.total, 1);
  });

  it('returns the scheduler-owned next run in the cron API snapshot', async () => {
    const route = await import('../../app/api/cron/route');

    const created = await route.POST(
      makeRequest('http://localhost/api/cron', {
        method: 'POST',
        body: JSON.stringify({
          cron: '0 0 * * *',
          prompt: 'Run nightly',
        }),
      }),
    );
    assert.equal(created.status, 200);

    const response = await route.GET();
    const tasks = await response.json() as Array<{ nextRunAt?: number | null }>;

    assert.equal(tasks.length, 1);
    assert.equal(typeof tasks[0]?.nextRunAt, 'number');
    assert.ok((tasks[0]?.nextRunAt ?? 0) > Date.now());
  });

  it('rejects the removed recurring field', async () => {
    const route = await import('../../app/api/cron/route');

    const response = await route.POST(
      makeRequest('http://localhost/api/cron', {
        method: 'POST',
        body: JSON.stringify({ cron: '0 0 * * *', prompt: 'Run nightly', recurring: true }),
      }),
    );

    assert.equal(response.status, 400);
    assert.deepEqual(await readJson(response), { error: 'recurring is no longer supported' });
  });

  it('deletes executions so removed tasks no longer contribute unread markers', async () => {
    const cronRoute = await import('../../app/api/cron/route');
    const executionsRoute = await import('../../app/api/cron/executions/route');
    seedCronTask('cron-task-delete-unread', 'Clear unread results');
    getDb().prepare(
      `INSERT INTO cron_executions (id, cron_task_id, prompt, status, completed_at, read_at)
       VALUES (?, ?, ?, 'succeeded', datetime('now'), NULL)`,
    ).run('cron-execution-unread', 'cron-task-delete-unread', 'Clear unread results');

    const before = await executionsRoute.GET(makeRequest('http://localhost/api/cron/executions?unread=true'));
    assert.deepEqual(await readJson(before), { total: 1, taskIds: ['cron-task-delete-unread'] });

    const deleted = await cronRoute.DELETE(
      makeRequest('http://localhost/api/cron?id=cron-task-delete-unread', { method: 'DELETE' }),
    );
    assert.equal(deleted.status, 200);
    assert.equal(
      (getDb().prepare('SELECT COUNT(*) AS count FROM cron_executions WHERE cron_task_id = ?')
        .get('cron-task-delete-unread') as { count: number }).count,
      0,
    );

    const after = await executionsRoute.GET(makeRequest('http://localhost/api/cron/executions?unread=true'));
    assert.deepEqual(await readJson(after), { total: 0, taskIds: [] });
  });

  it('does not count unread executions for tasks that no longer exist', async () => {
    const executionsRoute = await import('../../app/api/cron/executions/route');
    getDb().prepare(
      `INSERT INTO cron_executions (id, cron_task_id, prompt, status, completed_at, read_at)
       VALUES (?, ?, ?, 'succeeded', datetime('now'), NULL)`,
    ).run('orphaned-cron-execution', 'deleted-cron-task', 'Old result');

    const response = await executionsRoute.GET(makeRequest('http://localhost/api/cron/executions?unread=true'));
    assert.deepEqual(await readJson(response), { total: 0, taskIds: [] });
  });

  it('rejects an invalid cron expression on PATCH without modifying the task', async () => {
    const route = await import('../../app/api/cron/route');
    seedCronTask('cron-task-invalid-patch', 'Keep this prompt');
    const original = getDb().prepare('SELECT * FROM cron_tasks WHERE id = ?')
      .get('cron-task-invalid-patch');

    const response = await route.PATCH(
      makeRequest('http://localhost/api/cron', {
        method: 'PATCH',
        body: JSON.stringify({
          id: 'cron-task-invalid-patch',
          cron: 'bad expression',
          prompt: 'Do not persist this prompt',
        }),
      }),
    );

    assert.equal(response.status, 400);
    assert.deepEqual(
      getDb().prepare('SELECT * FROM cron_tasks WHERE id = ?')
        .get('cron-task-invalid-patch'),
      original,
    );
  });

  it('rejects a mixed enable and schedule PATCH without modifying an invalid disabled task', async () => {
    const route = await import('../../app/api/cron/route');
    seedCronTask('cron-task-mixed-patch', 'Keep this prompt');
    getDb().prepare(
      'UPDATE cron_tasks SET cron = ?, enabled = ?, validation_error = ? WHERE id = ?'
    ).run('bad expression', 0, 'invalid cron', 'cron-task-mixed-patch');
    const original = getDb().prepare('SELECT * FROM cron_tasks WHERE id = ?')
      .get('cron-task-mixed-patch');

    const response = await route.PATCH(
      makeRequest('http://localhost/api/cron', {
        method: 'PATCH',
        body: JSON.stringify({
          id: 'cron-task-mixed-patch',
          enabled: true,
          cron: '0 0 * * *',
        }),
      }),
    );

    assert.equal(response.status, 400);
    assert.deepEqual(
      getDb().prepare('SELECT * FROM cron_tasks WHERE id = ?')
        .get('cron-task-mixed-patch'),
      original,
    );
  });

  it('recomputes next run and clears validation errors after a valid PATCH', async () => {
    const route = await import('../../app/api/cron/route');
    seedCronTask('cron-task-valid-patch', 'Update my schedule');
    getDb().prepare(
      'UPDATE cron_tasks SET next_run_at = ?, validation_error = ? WHERE id = ?'
    ).run(123, 'old error', 'cron-task-valid-patch');

    const response = await route.PATCH(
      makeRequest('http://localhost/api/cron', {
        method: 'PATCH',
        body: JSON.stringify({
          id: 'cron-task-valid-patch',
          cron: '0 0 * * *',
        }),
      }),
    );

    assert.equal(response.status, 200);
    const row = getDb().prepare(
      'SELECT cron, next_run_at, validation_error FROM cron_tasks WHERE id = ?'
    ).get('cron-task-valid-patch') as {
      cron: string;
      next_run_at: number | null;
      validation_error: string | null;
    };
    assert.equal(row.cron, '0 0 * * *');
    assert.equal(typeof row.next_run_at, 'number');
    assert.notEqual(row.next_run_at, 123);
    assert.equal(row.validation_error, null);
  });

  it('preserves validation errors when a valid PATCH mutation fails', async () => {
    const route = await import('../../app/api/cron/route');
    await cronGlobal.__zerone_cron_runtime__!.start();
    seedCronTask('cron-task-failed-patch', 'Keep this prompt');
    getDb().prepare(
      'UPDATE cron_tasks SET validation_error = ? WHERE id = ?'
    ).run('old error', 'cron-task-failed-patch');
    getDb().exec(`
      CREATE TRIGGER reject_cron_change
      BEFORE UPDATE OF cron ON cron_tasks
      WHEN NEW.cron != OLD.cron
      BEGIN
        SELECT RAISE(ABORT, 'cron mutation failed');
      END;
    `);

    await assert.rejects(
      route.PATCH(
        makeRequest('http://localhost/api/cron', {
          method: 'PATCH',
          body: JSON.stringify({
            id: 'cron-task-failed-patch',
            cron: '0 0 * * *',
          }),
        }),
      ),
      /cron mutation failed/,
    );

    const row = getDb().prepare(
      'SELECT validation_error FROM cron_tasks WHERE id = ?'
    ).get('cron-task-failed-patch') as { validation_error: string | null };
    assert.equal(row.validation_error, 'old error');
  });

  it('requires the Electron-held token for the service shutdown endpoint', async () => {
    const route = await import('../../app/api/cron/shutdown/route');
    const runtime = cronGlobal.__zerone_cron_runtime__!;
    process.env.ZERONE_CRON_SHUTDOWN_TOKEN = 'electron-secret';
    await runtime.start();

    const unauthorized = await route.POST(
      makeRequest('http://localhost/api/cron/shutdown', { method: 'POST' }),
    );
    assert.equal(unauthorized.status, 401);
    assert.equal(runtime.isStarted(), true);

    const response = await route.POST(
      makeRequest('http://localhost/api/cron/shutdown', {
        method: 'POST',
        headers: { authorization: 'Bearer electron-secret' },
      }),
    );

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(runtime.isStarted(), false);
  });

  it('gets and updates a cron execution by id using awaited params', async () => {
    const collectionRoute = await import('../../app/api/cron/executions/route');
    const itemRoute = await import('../../app/api/cron/executions/[id]/route');

    seedCronTask('cron-task-2', 'Sync status');

    const created = await collectionRoute.POST(
      makeRequest('http://localhost/api/cron/executions', {
        method: 'POST',
        body: JSON.stringify({ cron_task_id: 'cron-task-2' }),
      }),
    );
    const createdBody = await readJson(created);
    const id = createdBody.executionId as string;

    const found = await itemRoute.GET(makeRequest(`http://localhost/api/cron/executions/${id}`), {
      params: Promise.resolve({ id }),
    });
    assert.equal(found.status, 200);

    const patched = await itemRoute.PATCH(
      makeRequest(`http://localhost/api/cron/executions/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: 'succeeded',
          output: 'done',
          error: null,
        }),
      }),
      { params: Promise.resolve({ id }) },
    );
    assert.equal(patched.status, 200);

    const patchedBody = await readJson(patched);
    const execution = patchedBody.execution as { status: string; output: string; error: string | null };
    assert.equal(execution.status, 'succeeded');
    assert.equal(execution.output, 'done');
    assert.equal(execution.error, null);
  });

  it('creates hidden chat sessions when requested', async () => {
    const route = await import('../../app/api/chat/sessions/route');
    const workDir = fs.mkdtempSync(path.join(tmpDir, 'project-'));

    const response = await route.POST(
      makeRequest('http://localhost/api/chat/sessions', {
        method: 'POST',
        body: JSON.stringify({
          title: 'Hidden Cron Session',
          working_directory: workDir,
          hidden: true,
        }),
      }),
    );

    assert.equal(response.status, 201);
    const body = await readJson(response);
    const session = body.session as { title: string; hidden?: number };
    assert.equal(session.title, 'Hidden Cron Session');
    assert.equal(session.hidden, 1);
  });

  it('cleans up test fixtures', () => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
