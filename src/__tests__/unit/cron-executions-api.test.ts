import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yione-cron-api-test-'));
process.env.YIONE_DATA_DIR = tmpDir;

/* eslint-disable @typescript-eslint/no-require-imports */
const { closeDb } = require('../../lib/db') as typeof import('../../lib/db');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function makeRequest(url: string, init?: RequestInit): any {
  const { NextRequest } = require('next/server');
  return new NextRequest(url, init);
}

async function readJson(response: Response) {
  return response.json() as Promise<Record<string, unknown>>;
}

describe('cron execution API routes', () => {
  beforeEach(() => {
    closeDb();
  });

  afterEach(() => {
    closeDb();
  });

  it('creates and lists cron executions for a task', async () => {
    const route = await import('../../app/api/cron/executions/route');

    const missing = await route.GET(makeRequest('http://localhost/api/cron/executions'));
    assert.equal(missing.status, 400);

    const created = await route.POST(
      makeRequest('http://localhost/api/cron/executions', {
        method: 'POST',
        body: JSON.stringify({
          cron_task_id: 'cron-task-1',
          session_id: 'session-1',
          prompt: 'Run daily report',
        }),
      }),
    );
    assert.equal(created.status, 201);

    const createdBody = await readJson(created);
    assert.deepEqual(createdBody.execution, {
      id: (createdBody.execution as { id: string }).id,
      cron_task_id: 'cron-task-1',
      session_id: 'session-1',
      prompt: 'Run daily report',
      status: 'running',
      output: null,
      error: null,
      started_at: (createdBody.execution as { started_at: string }).started_at,
      completed_at: null,
      scheduled_fire_time: null,
    });

    const listed = await route.GET(
      makeRequest('http://localhost/api/cron/executions?cronTaskId=cron-task-1&limit=10&offset=0'),
    );
    assert.equal(listed.status, 200);

    const listedBody = await readJson(listed);
    const executions = listedBody.executions as Array<{ id: string; cron_task_id: string; prompt: string }>;
    assert.equal(executions.length, 1);
    assert.equal(executions[0].cron_task_id, 'cron-task-1');
    assert.equal(executions[0].prompt, 'Run daily report');
  });

  it('gets and updates a cron execution by id using awaited params', async () => {
    const collectionRoute = await import('../../app/api/cron/executions/route');
    const itemRoute = await import('../../app/api/cron/executions/[id]/route');

    const created = await collectionRoute.POST(
      makeRequest('http://localhost/api/cron/executions', {
        method: 'POST',
        body: JSON.stringify({ cron_task_id: 'cron-task-2', prompt: 'Sync status' }),
      }),
    );
    const createdBody = await readJson(created);
    const id = (createdBody.execution as { id: string }).id;

    const found = await itemRoute.GET(makeRequest(`http://localhost/api/cron/executions/${id}`), {
      params: Promise.resolve({ id }),
    });
    assert.equal(found.status, 200);

    const patched = await itemRoute.PATCH(
      makeRequest(`http://localhost/api/cron/executions/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: 'completed',
          output: 'done',
          error: null,
        }),
      }),
      { params: Promise.resolve({ id }) },
    );
    assert.equal(patched.status, 200);

    const patchedBody = await readJson(patched);
    const execution = patchedBody.execution as { status: string; output: string; error: string | null };
    assert.equal(execution.status, 'completed');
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
