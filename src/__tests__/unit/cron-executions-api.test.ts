import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

let tmpDir: string;
const originalDataDir = process.env.ZERONE_DATA_DIR;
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
      recurring INTEGER NOT NULL DEFAULT 1,
      permanent INTEGER NOT NULL DEFAULT 0,
      agent_id TEXT,
      name TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      model_id TEXT,
      provider_id TEXT
    )
  `);
  const existing = db.prepare('SELECT id FROM cron_tasks WHERE id = ?').get(id);
  if (!existing) {
    db.prepare(
      'INSERT INTO cron_tasks (id, cron, prompt, created_at, recurring, permanent) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, '* * * * *', prompt, Date.now(), 1, 0);
  }
}

describe('cron execution API routes', () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-cron-api-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    cleanupDirs.push(tmpDir);
    closeDb();
    executorCalls = [];
    cronGlobal.__zerone_cron_service__ = new CronService(new CronRuntime({
      executor: async (task, executionId) => {
        executorCalls.push({ taskId: task.id, executionId });
        return { output: '' };
      },
    }));
  });

  afterEach(async () => {
    await cronGlobal.__zerone_cron_service__?.stop({ drainMs: 0 });
    delete cronGlobal.__zerone_cron_service__;
    closeDb();
    if (originalDataDir === undefined) {
      delete process.env.ZERONE_DATA_DIR;
    } else {
      process.env.ZERONE_DATA_DIR = originalDataDir;
    }
  });

  it('creates and lists cron executions for a task', async () => {
    const route = await import('../../app/api/cron/executions/route');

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
          recurring: true,
          permanent: true,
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
