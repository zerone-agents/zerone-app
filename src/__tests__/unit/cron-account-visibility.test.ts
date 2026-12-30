import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import type { WebSocket } from 'ws';
import type { CronExecution, CronTask } from '@/types';
import {
  closeDb,
  getCronExecution,
  getDb,
  setCurrentAccountKey,
} from '@/lib/db';
import { CronService } from '@/lib/cron/cron-service';
import { CronRuntime } from '@/lib/cron/cron-runtime';
import {
  CRON_ACCOUNT_CONTEXT_HEADER,
  CRON_ACCOUNT_CONTEXT_MISMATCH,
  CRON_ACCOUNT_KEY_HEADER,
  CRON_ACCOUNT_SYNC_PENDING,
  CRON_TRUSTED_ACCOUNT_CONTEXT,
  decodeCronAccountHeader,
  encodeCronAccountHeader,
} from '@/lib/cron/account-visibility';
import {
  broadcastCronExecutionChanged,
  broadcastCronTaskChanged,
  cleanupClient,
  handleWebSocketMessage,
  registerClient,
} from '@/lib/ws-server';

const ACCOUNT_A = JSON.stringify(['tenant-a', 'user-a']);
const ACCOUNT_B = JSON.stringify(['tenant-b', 'user-b']);

type CronGlobal = typeof globalThis & {
  __zerone_cron_service__?: InstanceType<typeof CronService>;
  __zerone_cron_runtime__?: InstanceType<typeof CronRuntime>;
};
const cronGlobal = globalThis as CronGlobal;

let tmpDir: string | undefined;
const originalDataDir = process.env.ZERONE_DATA_DIR;
const cleanupDirs: string[] = [];

process.on('exit', () => {
  for (const dir of cleanupDirs) {
    try {
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    } catch { /* ignore on exit */ }
  }
});

function makeRequest(url: string, init?: RequestInit): NextRequest {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { NextRequest } = require('next/server');
  return new NextRequest(url, init);
}

function seedTask(opts: {
  id: string;
  name: string;
  prompt: string;
  ownerSessionId?: string | null;
  ownerAccountId?: string | null;
}) {
  getDb().prepare(`INSERT INTO cron_tasks
    (id, name, cron, prompt, created_at, enabled, owner_session_id, owner_account_id, owner_workspace)
    VALUES (?, ?, '0 0 * * *', ?, ?, 0, ?, ?, ?)`)
    .run(
      opts.id,
      opts.name,
      opts.prompt,
      Date.now(),
      opts.ownerSessionId ?? null,
      opts.ownerAccountId ?? null,
      opts.ownerSessionId ? '/tmp/cron-account-visibility' : null,
    );
}

function seedExecution(id: string, taskId: string, prompt: string) {
  getDb().prepare(`INSERT INTO cron_executions
    (id, cron_task_id, session_id, prompt, status, started_at, completed_at, read_at, scheduled_fire_time)
    VALUES (?, ?, NULL, ?, 'succeeded', datetime('now'), datetime('now'), NULL, 1)`)
    .run(id, taskId, prompt);
}

function seedAll() {
  seedTask({ id: 'task-a', name: 'A Secret Task Name', prompt: 'A secret prompt text', ownerSessionId: 'session-a', ownerAccountId: ACCOUNT_A });
  seedTask({ id: 'task-b', name: 'B Task Name', prompt: 'B prompt text', ownerSessionId: 'session-b', ownerAccountId: ACCOUNT_B });
  seedTask({ id: 'task-legacy', name: 'Legacy Shared Task', prompt: 'legacy prompt text' });
  seedTask({ id: 'task-incomplete', name: 'Incomplete Binding', prompt: 'incomplete prompt', ownerSessionId: 'session-missing', ownerAccountId: null });
  seedExecution('exec-a', 'task-a', 'A secret prompt text');
  seedExecution('exec-b', 'task-b', 'B prompt text');
  seedExecution('exec-legacy', 'task-legacy', 'legacy prompt text');
}

function createdMockWebSocket(): { ws: WebSocket; sent: string[] } {
  const sent: string[] = [];
  const ws = {
    readyState: 1,
    send: (data: string) => sent.push(data),
    on: () => undefined,
    terminate: () => undefined,
    close: () => undefined,
  } as unknown as WebSocket;
  return { ws, sent };
}

describe('Cron task-center account visibility', () => {
  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-cron-visibility-'));
    cleanupDirs.push(tmpDir);
    process.env.ZERONE_DATA_DIR = tmpDir;
    closeDb();
    getDb();
    const runtime = new CronRuntime({
      executor: async () => ({ output: '' }),
      ownerExecutor: async () => ({ output: '' }),
      isOwnerSessionBusy: () => true,
    });
    cronGlobal.__zerone_cron_runtime__ = runtime;
    cronGlobal.__zerone_cron_service__ = new CronService(runtime);
    await runtime.start();
    setCurrentAccountKey(ACCOUNT_A);
    seedAll();
  });

  afterEach(async () => {
    await cronGlobal.__zerone_cron_service__?.stop({ drainMs: 0 });
    delete cronGlobal.__zerone_cron_service__;
    delete cronGlobal.__zerone_cron_runtime__;
    closeDb();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = undefined;
    if (originalDataDir === undefined) delete process.env.ZERONE_DATA_DIR;
    else process.env.ZERONE_DATA_DIR = originalDataDir;
  });

  it('GET /api/cron hides other-account names/prompts, restores on switch back, and keeps legacy unowned tasks shared', async () => {
    const { GET } = await import('@/app/api/cron/route');

    const asA = await (await GET()).json() as CronTask[];
    assert.deepEqual(asA.map((task) => task.id).sort(), ['task-a', 'task-legacy']);
    assert.equal(asA.some((task) => task.name === 'B Task Name' || task.prompt.includes('B prompt')), false);
    assert.equal(asA.some((task) => task.id === 'task-incomplete'), false);

    setCurrentAccountKey(ACCOUNT_B);
    const asB = await (await GET()).json() as CronTask[];
    assert.deepEqual(asB.map((task) => task.id).sort(), ['task-b', 'task-legacy']);
    assert.equal(JSON.stringify(asB).includes('A Secret Task Name'), false);
    assert.equal(JSON.stringify(asB).includes('A secret prompt text'), false);
    assert.equal(asB.some((task) => task.id === 'task-incomplete'), false);

    setCurrentAccountKey(ACCOUNT_A);
    const restoredA = await (await GET()).json() as CronTask[];
    assert.deepEqual(restoredA.map((task) => task.id).sort(), ['task-a', 'task-legacy']);

    setCurrentAccountKey(null);
    const signedOut = await (await GET()).json() as CronTask[];
    assert.deepEqual(signedOut.map((task) => task.id), ['task-legacy']);
  });

  it('task detail, unread, execution item and mutation endpoints enforce the same account scope', async () => {
    const cronRoute = await import('@/app/api/cron/route');
    const executionsRoute = await import('@/app/api/cron/executions/route');
    const itemRoute = await import('@/app/api/cron/executions/[id]/route');

    setCurrentAccountKey(ACCOUNT_B);

    const hiddenHistory = await executionsRoute.GET(makeRequest('http://localhost/api/cron/executions?cronTaskId=task-a'));
    assert.equal(hiddenHistory.status, 404);
    const hiddenDates = await executionsRoute.GET(makeRequest('http://localhost/api/cron/executions?cronTaskId=task-a&dateOptions=true'));
    assert.equal(hiddenDates.status, 404);
    const hiddenReadAll = await executionsRoute.PATCH(makeRequest('http://localhost/api/cron/executions', {
      method: 'PATCH',
      body: JSON.stringify({ cronTaskId: 'task-a', readAll: true }),
    }));
    assert.equal(hiddenReadAll.status, 404);

    const unread = await executionsRoute.GET(makeRequest('http://localhost/api/cron/executions?unread=true'));
    assert.equal(unread.status, 200);
    const unreadBody = await unread.json() as { total: number; taskIds: string[] };
    assert.deepEqual(unreadBody.taskIds.sort(), ['task-b', 'task-legacy']);
    assert.equal(unreadBody.total, 2);
    assert.equal(unreadBody.taskIds.includes('task-a'), false);

    const hiddenExecution = await itemRoute.GET(makeRequest('http://localhost/api/cron/executions/exec-a'), {
      params: Promise.resolve({ id: 'exec-a' }),
    });
    assert.equal(hiddenExecution.status, 404);
    const hiddenExecutionPatch = await itemRoute.PATCH(makeRequest('http://localhost/api/cron/executions/exec-a', {
      method: 'PATCH',
      body: JSON.stringify({ read: true }),
    }), { params: Promise.resolve({ id: 'exec-a' }) });
    assert.equal(hiddenExecutionPatch.status, 404);
    const hiddenExecutionDelete = await itemRoute.DELETE(makeRequest('http://localhost/api/cron/executions/exec-a', {
      method: 'DELETE',
    }), { params: Promise.resolve({ id: 'exec-a' }) });
    assert.equal(hiddenExecutionDelete.status, 404);
    assert.equal(getCronExecution('exec-a')?.read_at ?? null, null);

    const hiddenFire = await executionsRoute.POST(makeRequest('http://localhost/api/cron/executions', {
      method: 'POST',
      body: JSON.stringify({ cron_task_id: 'task-a' }),
    }));
    assert.equal(hiddenFire.status, 404);

    const hiddenPatch = await cronRoute.PATCH(makeRequest('http://localhost/api/cron', {
      method: 'PATCH',
      body: JSON.stringify({ id: 'task-a', name: 'Hacked by B' }),
    }));
    assert.equal(hiddenPatch.status, 404);
    const hiddenDelete = await cronRoute.DELETE(makeRequest('http://localhost/api/cron?id=task-a', { method: 'DELETE' }));
    assert.equal(hiddenDelete.status, 404);
    const taskA = getDb().prepare('SELECT name, prompt FROM cron_tasks WHERE id = ?').get('task-a') as { name: string; prompt: string };
    assert.equal(taskA.name, 'A Secret Task Name');
    assert.equal(taskA.prompt, 'A secret prompt text');

    setCurrentAccountKey(ACCOUNT_A);
    const history = await executionsRoute.GET(makeRequest('http://localhost/api/cron/executions?cronTaskId=task-a'));
    assert.equal(history.status, 200);
    const historyBody = await history.json() as { total: number; executions: Array<{ id: string }> };
    assert.equal(historyBody.total, 1);
    assert.equal(historyBody.executions[0]?.id, 'exec-a');

    const execution = await itemRoute.GET(makeRequest('http://localhost/api/cron/executions/exec-a'), {
      params: Promise.resolve({ id: 'exec-a' }),
    });
    assert.equal(execution.status, 200);

    const patched = await cronRoute.PATCH(makeRequest('http://localhost/api/cron', {
      method: 'PATCH',
      body: JSON.stringify({ id: 'task-a', name: 'A renamed by A' }),
    }));
    assert.equal(patched.status, 200);
    const taskAAfter = getDb().prepare('SELECT name FROM cron_tasks WHERE id = ?').get('task-a') as { name: string };
    assert.equal(taskAAfter.name, 'A renamed by A');

    const legacyHistory = await executionsRoute.GET(makeRequest('http://localhost/api/cron/executions?cronTaskId=task-legacy'));
    assert.equal(legacyHistory.status, 200);
  });

  it('legacy unowned task details stay accessible across account switches while incomplete owner bindings fail closed', async () => {
    const executionsRoute = await import('@/app/api/cron/executions/route');
    const itemRoute = await import('@/app/api/cron/executions/[id]/route');

    setCurrentAccountKey(ACCOUNT_B);
    const legacyHistory = await executionsRoute.GET(makeRequest('http://localhost/api/cron/executions?cronTaskId=task-legacy'));
    assert.equal(legacyHistory.status, 200);
    const legacyExecution = await itemRoute.GET(makeRequest('http://localhost/api/cron/executions/exec-legacy'), {
      params: Promise.resolve({ id: 'exec-legacy' }),
    });
    assert.equal(legacyExecution.status, 200);

    seedExecution('exec-incomplete', 'task-incomplete', 'incomplete prompt');
    const incompleteHistory = await executionsRoute.GET(makeRequest('http://localhost/api/cron/executions?cronTaskId=task-incomplete'));
    assert.equal(incompleteHistory.status, 404);
    const incompleteExecution = await itemRoute.GET(makeRequest('http://localhost/api/cron/executions/exec-incomplete'), {
      params: Promise.resolve({ id: 'exec-incomplete' }),
    });
    assert.equal(incompleteExecution.status, 404);
  });

  it('websocket cron broadcasts are withheld from the non-owning account and resume after switching back', async () => {
    const taskA: CronTask = {
      id: 'task-a',
      name: 'A Secret Task Name',
      cron: '0 0 * * *',
      prompt: 'A secret prompt text',
      createdAt: 1,
      ownerSessionId: 'session-a',
      ownerAccountId: ACCOUNT_A,
    };
    const legacyTask: CronTask = {
      id: 'task-legacy',
      name: 'Legacy Shared Task',
      cron: '0 0 * * *',
      prompt: 'legacy prompt text',
      createdAt: 1,
    };
    const executionA: CronExecution = {
      id: 'exec-a',
      cron_task_id: 'task-a',
      session_id: null,
      prompt: 'A secret prompt text',
      status: 'succeeded',
      output: null,
      error: null,
      skip_reason: null,
      started_at: '2026-01-01 00:00:00',
      completed_at: '2026-01-01 00:00:01',
      scheduled_fire_time: 1,
    };

    const { ws, sent } = createdMockWebSocket();
    registerClient(ws);
    handleWebSocketMessage(ws, { type: 'subscribe', topic: 'cron' });
    try {
      setCurrentAccountKey(ACCOUNT_B);
      broadcastCronTaskChanged(taskA);
      broadcastCronExecutionChanged(executionA);
      assert.equal(sent.length, 0);

      broadcastCronTaskChanged(legacyTask);
      assert.equal(sent.length, 1);

      setCurrentAccountKey(ACCOUNT_A);
      broadcastCronTaskChanged(taskA);
      broadcastCronExecutionChanged(executionA);
      assert.equal(sent.length, 3);
    } finally {
      cleanupClient(ws);
    }
  });

  it('binds standalone manual POST tasks to the trusted account (not a session), adds response account headers, and returns stable fireNow 404 codes', async () => {
    const cronRoute = await import('@/app/api/cron/route');
    const executionsRoute = await import('@/app/api/cron/executions/route');
    setCurrentAccountKey(ACCOUNT_A);
    const created = await cronRoute.POST(new NextRequest('http://localhost/api/cron', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'manual A task', cron: '0 0 1 1 *', prompt: 'standalone prompt' }),
    }));
    assert.equal(created.status, 200);
    assert.deepEqual(decodeCronAccountHeader(created.headers.get(CRON_ACCOUNT_KEY_HEADER)), { present: true, accountKey: ACCOUNT_A });
    const { id } = await created.json() as { id: string };
    const row = getDb().prepare('SELECT owner_account_id, owner_session_id, owner_workspace FROM cron_tasks WHERE id = ?').get(id) as Record<string, unknown>;
    assert.equal(row.owner_account_id, ACCOUNT_A);
    assert.equal(row.owner_session_id, null);
    assert.equal(row.owner_workspace, null);

    // Visible to A, hidden from B, and excluded from A list after switching away.
    const aList = await (await cronRoute.GET()).json() as CronTask[];
    assert.ok(aList.some((task) => task.id === id));
    setCurrentAccountKey(ACCOUNT_B);
    const bList = await (await cronRoute.GET()).json() as CronTask[];
    assert.ok(!bList.some((task) => task.id === id));

    // Standalone manual creation when signed out remains legacy shared (no session binding).
    setCurrentAccountKey(null);
    const signedOutCreated = await cronRoute.POST(new NextRequest('http://localhost/api/cron', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'manual signed out', cron: '0 0 1 1 *', prompt: 'shared prompt' }),
    }));
    assert.deepEqual(decodeCronAccountHeader(signedOutCreated.headers.get(CRON_ACCOUNT_KEY_HEADER)), { present: true, accountKey: null });
    const { id: sharedId } = await signedOutCreated.json() as { id: string };
    const sharedRow = getDb().prepare('SELECT owner_account_id FROM cron_tasks WHERE id = ?').get(sharedId) as { owner_account_id: string | null };
    assert.equal(sharedRow.owner_account_id, null);

    // Stable machine-readable fireNow codes for missing or hidden tasks.
    for (const targetId of ['no-such-task', id]) {
      const res = await executionsRoute.POST(new NextRequest('http://localhost/api/cron/executions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cron_task_id: targetId }),
      }));
      assert.equal(res.status, 404);
      const body = await res.json() as { error: string; code: string };
      assert.equal(body.error, 'CRON_TASK_NOT_FOUND');
      assert.equal(body.code, 'CRON_TASK_NOT_FOUND');
    }
  });

  it('rejects trusted-context POST when server account sync is missing or mismatched, and returns stable 404 for missing PATCH', async () => {
    const cronRoute = await import('@/app/api/cron/route');
    const countTasks = () => (getDb().prepare('SELECT COUNT(*) AS count FROM cron_tasks').get() as { count: number }).count;
    const trustedHeaders = (accountKey: string | null) => ({
      'content-type': 'application/json',
      [CRON_ACCOUNT_CONTEXT_HEADER]: CRON_TRUSTED_ACCOUNT_CONTEXT,
      [CRON_ACCOUNT_KEY_HEADER]: encodeCronAccountHeader(accountKey),
    });
    const before = countTasks();

    setCurrentAccountKey(null);
    const pending = await cronRoute.POST(new NextRequest('http://localhost/api/cron', {
      method: 'POST',
      headers: trustedHeaders(ACCOUNT_B),
      body: JSON.stringify({ name: 'pending sync', cron: '0 0 1 1 *', prompt: 'must not persist' }),
    }));
    assert.equal(pending.status, 409);
    assert.equal((await pending.json() as { code: string }).code, CRON_ACCOUNT_SYNC_PENDING);
    assert.equal(countTasks(), before);

    setCurrentAccountKey(ACCOUNT_A);
    const mismatch = await cronRoute.POST(new NextRequest('http://localhost/api/cron', {
      method: 'POST',
      headers: trustedHeaders(ACCOUNT_B),
      body: JSON.stringify({ name: 'mismatch', cron: '0 0 1 1 *', prompt: 'must not persist as A or shared' }),
    }));
    assert.equal(mismatch.status, 409);
    assert.equal((await mismatch.json() as { code: string }).code, CRON_ACCOUNT_CONTEXT_MISMATCH);
    assert.equal(countTasks(), before);

    setCurrentAccountKey(ACCOUNT_B);
    const created = await cronRoute.POST(new NextRequest('http://localhost/api/cron', {
      method: 'POST',
      headers: trustedHeaders(ACCOUNT_B),
      body: JSON.stringify({ name: 'trusted B', cron: '0 0 1 1 *', prompt: 'bound to B' }),
    }));
    assert.equal(created.status, 200);
    const { id } = await created.json() as { id: string };
    const row = getDb().prepare('SELECT owner_account_id, owner_session_id FROM cron_tasks WHERE id = ?').get(id) as { owner_account_id: string; owner_session_id: null };
    assert.equal(row.owner_account_id, ACCOUNT_B);
    assert.equal(row.owner_session_id, null);

    const missingPatch = await cronRoute.PATCH(new NextRequest('http://localhost/api/cron', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'task-does-not-exist', name: 'gone' }),
    }));
    assert.equal(missingPatch.status, 404);
    const missingBody = await missingPatch.json() as { error: string; code: string };
    assert.equal(missingBody.error, 'CRON_TASK_NOT_FOUND');
    assert.equal(missingBody.code, 'CRON_TASK_NOT_FOUND');
  });
});
