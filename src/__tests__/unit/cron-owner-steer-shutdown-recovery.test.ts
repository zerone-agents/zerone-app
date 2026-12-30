import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { NextRequest } from 'next/server';
import { closeDb, createSession, getDb, setCurrentAccountKey, setSessionRuntimeStatus } from '../../lib/db';
import { ContinueClaimStore } from '../../lib/db/continue-claims';
import { OwnerCronController } from '../../lib/cron/owner-cron-controller';
import {
  CronShutdownNotStartedError, executeOwnedCronInSession,
} from '../../lib/cron/owner-executor';
import { registerOwnerCronWakeHandler, unregisterOwnerCronWakeHandler } from '../../lib/cron/owner-wake';
import { POST as steerPOST } from '../../app/api/chat/steer/route';
import { beginPreparingShutdown, isShutdownBlocked, resetShutdownGateForTests } from '../../lib/shutdown-gate';
import { getStreamRegistry } from '../../lib/stream-registry';

const ACCOUNT_KEY = JSON.stringify(['tenant-a', 'user-a']);

function setup(): void {
  resetShutdownGateForTests();
  closeDb();
  setCurrentAccountKey(ACCOUNT_KEY);
  getDb();
}

function cleanup(): void {
  resetShutdownGateForTests();
  getStreamRegistry().dispose();
  closeDb();
}

function seedOwnerTaskWithBinding(prompt = '检查定时窗口') {
  const s = createSession('Owner session', 'claude-sonnet-4-5', undefined, '/tmp/owner-steer-ws');
  const workspace = getDb().prepare('SELECT sdk_cwd, working_directory, workspace_directory FROM chat_sessions WHERE id=?')
    .get(s.id) as { sdk_cwd?: string | null; working_directory?: string | null; workspace_directory?: string | null };
  const ws = workspace.sdk_cwd || workspace.working_directory || workspace.workspace_directory || '';
  const taskId = crypto.randomUUID();
  getDb().prepare(`INSERT INTO cron_tasks
    (id, name, cron, prompt, created_at, enabled, owner_session_id, owner_account_id, owner_workspace)
    VALUES (?, 'Owner task', '*/5 * * * *', ?, ?, 1, ?, ?, ?)`)
    .run(taskId, prompt, Date.now(), s.id, ACCOUNT_KEY, ws);
  return { sessionId: s.id, taskId, task: { id: taskId, name: 'Owner task', cron: '*/5 * * * *', prompt, createdAt: Date.now(), ownerSessionId: s.id, ownerAccountId: ACCOUNT_KEY, ownerWorkspace: ws } };
}

async function waitUntil(pred: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (pred()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('condition not met before timeout');
}

test('steer withdraw nudges lightweight owner Cron wake: no run while pending steer, one run after last withdraw', async () => {
  setup();
  try {
    const { sessionId, taskId } = seedOwnerTaskWithBinding();
    setSessionRuntimeStatus(sessionId, 'idle');
    const itemId = `steer-${crypto.randomUUID()}`;
    assert.equal(new ContinueClaimStore(getDb()).acceptPendingSteer(sessionId, itemId, null), true);

    let runs = 0;
    const controller = new OwnerCronController({
      ownerExecutor: async () => { runs += 1; return { output: 'done' }; },
    });
    const wake = () => controller.pump();
    registerOwnerCronWakeHandler(wake);
    try {
      const submitted = controller.submitManual(taskId);
      assert.ok(submitted);
      await controller.pump();
      assert.equal(runs, 0, 'pending steer keeps owner session busy; pump does not claim/run');

      const res = await steerPOST(new NextRequest('http://localhost/api/chat/steer', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, cancel: true, itemId }),
      }));
      assert.equal(res.status, 200);
      await waitUntil(() => runs === 1);
      await waitUntil(() => controller.getExecution(submitted!.executionId)?.status === 'succeeded');
      assert.equal(runs, 1, 'withdrawing last steer triggers exactly one owner Cron run');
    } finally {
      unregisterOwnerCronWakeHandler(wake);
      await controller.stop(0);
    }
  } finally { cleanup(); }
});

test('exact 503 SHUTDOWN_IN_PROGRESS (started=false, retryable=true) returns original execution to ready; re-pump runs once', async () => {
  setup();
  try {
    const { sessionId, taskId, task } = seedOwnerTaskWithBinding();
    void task;
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls === 1) {
        // Shutdown starts concurrently with the 503 response, closing the gate.
        beginPreparingShutdown(`sd-503-${Date.now()}`);
        return new Response(JSON.stringify({
          error: 'Application shutdown is in progress', code: 'SHUTDOWN_IN_PROGRESS', started: false, retryable: true,
        }), { status: 503, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error('unexpected extra fetch while shutdown gate is closed');
    }) as typeof fetch;

    const controller = new OwnerCronController({ fetchImpl, baseUrl: 'http://127.0.0.1:3999' });
    const submitted = controller.submitManual(taskId);
    assert.ok(submitted);
    const executionId = submitted!.executionId;
    await waitUntil(() => {
      const row = controller.getExecution(executionId);
      return row?.window_state === 'ready' && row.status === 'pending';
    });
    assert.equal(calls, 1);
    // claim bumped 1 -> 2, shutdown requeue bumped 2 -> 3 on the same row.
    assert.equal(controller.getExecution(executionId)?.claim_epoch, 3, 'requeued with bumped epoch, same row');
    assert.ok(isShutdownBlocked(), 'pump stays gated while shutdown flag is set');
    await controller.stop(0);

    resetShutdownGateForTests();
    setSessionRuntimeStatus(sessionId, 'idle');
    let rerunCount = 0;
    const reopened = new OwnerCronController({
      ownerExecutor: async () => { rerunCount += 1; return { output: 'rerun' }; },
    });
    try {
      await reopened.pump();
      await waitUntil(() => reopened.getExecution(executionId)?.status === 'succeeded');
      assert.equal(reopened.getExecution(executionId)?.id, executionId);
      assert.equal(rerunCount, 1, 'reopened/re-pumped same account runs the ready execution exactly once');
    } finally { await reopened.stop(0); }
  } finally { cleanup(); }
});

test('503 with started=true, missing retryable, or local handoff evidence never requeues', async () => {
  setup();
  try {
    const { task } = seedOwnerTaskWithBinding();
    const baseCtx = {
      executionId: 'exec-neg', task, sessionId: task.ownerSessionId!, claimEpoch: 1, coalescedCount: 1,
      scheduledStart: null, scheduledEnd: null, isManual: true, clientMessageId: `temp-${crypto.randomUUID()}`,
      signal: new AbortController().signal, baseUrl: 'http://127.0.0.1:3999',
      getBoundGenerationId: () => null, confirmHandoff: () => false, isClaimCurrent: () => true,
    };
    for (const body of [
      { code: 'SHUTDOWN_IN_PROGRESS', started: true, retryable: true },
      { code: 'SHUTDOWN_IN_PROGRESS', started: false, retryable: false },
      { code: 'OTHER_CODE', started: false, retryable: true },
    ]) {
      const fetchImpl = (async () => new Response(JSON.stringify(body), { status: 503 })) as typeof fetch;
      await assert.rejects(
        executeOwnedCronInSession({ ...baseCtx, fetchImpl }),
        (error: unknown) => !(error instanceof CronShutdownNotStartedError),
      );
    }
    const exactFetch = (async () => new Response(JSON.stringify({
      code: 'SHUTDOWN_IN_PROGRESS', started: false, retryable: true,
    }), { status: 503 })) as typeof fetch;
    await assert.rejects(executeOwnedCronInSession({ ...baseCtx, fetchImpl: exactFetch }), CronShutdownNotStartedError);

    // Local handoff evidence must block requeue even for a precise shutdown 503.
    for (const evidence of ['handoff_confirmed_at', 'generation_id'] as const) {
      const { taskId } = seedOwnerTaskWithBinding();
      const controller = new OwnerCronController({
        ownerExecutor: async (ctx) => {
          if (evidence === 'handoff_confirmed_at') {
            getDb().prepare('UPDATE cron_executions SET handoff_confirmed_at=? WHERE id=?').run(Date.now(), ctx.executionId);
          } else {
            getDb().prepare('UPDATE cron_executions SET generation_id=? WHERE id=?').run('gen-handoff', ctx.executionId);
          }
          throw new CronShutdownNotStartedError();
        },
      });
      const submitted = controller.submitManual(taskId);
      assert.ok(submitted);
      const rowId = submitted!.executionId;
      await waitUntil(() => ['failed', 'interrupted'].includes(controller.getExecution(rowId)?.status ?? ''));
      assert.equal(controller.getExecution(rowId)?.window_state, 'closed', `${evidence} evidence prevents ready redispatch`);
      await controller.stop(0);
    }
  } finally { cleanup(); }
});

test('shutdown gate closed stops pump claims entirely (claim count stays 0)', async () => {
  setup();
  try {
    const { sessionId, taskId } = seedOwnerTaskWithBinding();
    const executionId = crypto.randomUUID();
    getDb().prepare(`INSERT INTO cron_executions
      (id, cron_task_id, session_id, prompt, status, window_state, coalesced_count, claim_epoch)
      VALUES (?, ?, ?, '检查定时窗口', 'pending', 'ready', 1, 1)`)
      .run(executionId, taskId, sessionId);
    const before = getDb().prepare('SELECT window_state, claim_epoch FROM cron_executions WHERE id=?')
      .get(executionId) as { window_state: string; claim_epoch: number };
    let runs = 0;
    const gated = new OwnerCronController({ ownerExecutor: async () => { runs += 1; } });
    beginPreparingShutdown(`sd-claim-${Date.now()}`);
    await gated.pump();
    assert.equal(runs, 0);
    const after = getDb().prepare('SELECT window_state, claim_epoch FROM cron_executions WHERE id=?').get(executionId) as { window_state: string; claim_epoch: number };
    assert.equal(after.claim_epoch, before.claim_epoch, 'claim_epoch not bumped after shutdown gate closed');
    assert.equal(after.window_state, 'ready');
    await gated.stop(0);
  } finally { cleanup(); }
});
