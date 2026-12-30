import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { closeDb, createSession, getDb, setCurrentAccountKey, setSessionRuntimeStatus } from '../../lib/db';
import { OwnerCronController } from '../../lib/cron/owner-cron-controller';
import { CronShutdownNotStartedError } from '../../lib/cron/owner-executor';
import { beginPreparingShutdown, resetShutdownGateForTests } from '../../lib/shutdown-gate';

const ACCOUNT_KEY = JSON.stringify(['tenant-g', 'user-g']);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function waitUntil(predicate: () => boolean, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await sleep(5);
  }
}

function setup(): { db: Database.Database; sessionId: string; taskId: string } {
  resetShutdownGateForTests();
  closeDb();
  setCurrentAccountKey(ACCOUNT_KEY);
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const sessionId = createSession('Cron shutdown grace').id;
  setSessionRuntimeStatus(sessionId, 'idle');
  const taskId = `task-${crypto.randomUUID()}`;
  db.prepare(`INSERT INTO cron_tasks
    (id, name, cron, prompt, created_at, enabled, owner_session_id, owner_account_id, owner_workspace)
    VALUES (?, 'shutdown', '*/5 * * * *', '正文', 1, 1, ?, ?, '')`).run(taskId, sessionId, ACCOUNT_KEY);
  return { db, sessionId, taskId };
}

function cleanup() {
  resetShutdownGateForTests();
  closeDb();
}

function shutdown503Response(): Response {
  return new Response(JSON.stringify({ code: 'SHUTDOWN_IN_PROGRESS', started: false, retryable: true }), {
    status: 503,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('stop grace waits for delayed 503 body after headers and requeues the same execution once', async () => {
  const { sessionId, taskId } = setup();
  let fetchCalls = 0;
  let headersReturned = false;
  let releaseBody!: () => void;
  const bodyGate = new Promise<void>(resolve => { releaseBody = resolve; });
  const fetchImpl = (async () => {
    fetchCalls += 1;
    if (fetchCalls > 1) throw new Error('unexpected second fetch before requeue');
    const stream = new ReadableStream({
      async start(controller) {
        await bodyGate;
        controller.enqueue(new TextEncoder().encode(JSON.stringify({
          code: 'SHUTDOWN_IN_PROGRESS', started: false, retryable: true,
        })));
        controller.close();
      },
    });
    headersReturned = true;
    return new Response(stream, { status: 503, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try {
    const controller = new OwnerCronController({ fetchImpl, baseUrl: 'http://127.0.0.1:4199' });
    const executionId = controller.submitManual(taskId)!.executionId;
    await waitUntil(() => headersReturned);

    beginPreparingShutdown('grace-body');
    let stopped = false;
    const stopping = controller.stop(5000).then(() => { stopped = true; });
    await sleep(30);
    assert.equal(stopped, false, 'stop waits inside the grace window while the 503 body is unread');
    assert.equal(controller.getExecution(executionId)?.window_state, 'claimed');
    assert.equal(controller.getExecution(executionId)?.status, 'pending');

    releaseBody();
    await stopping;
    const row = controller.getExecution(executionId)!;
    assert.equal(row.window_state, 'ready');
    assert.equal(row.status, 'pending');
    assert.equal(row.generation_id, null);
    assert.equal(row.handoff_confirmed_at, null);
    assert.equal(row.message_receipt, null);
    assert.ok(row.claim_epoch > 1, 'requeue increments claim epoch');
    assert.equal(row.id, executionId, 'same execution id is requeued');

    resetShutdownGateForTests();
    setSessionRuntimeStatus(sessionId, 'idle');
    let runs = 0;
    const reopened = new OwnerCronController({
      ownerExecutor: async () => { runs += 1; return { output: 'ok' }; },
    });
    await reopened.pump();
    await waitUntil(() => reopened.getExecution(executionId)?.status === 'succeeded');
    await sleep(30);
    assert.equal(runs, 1, 'requeued execution runs exactly once after gate reopens');
    assert.deepEqual(reopened.getExecution(executionId)?.id, executionId);
    await reopened.stop(0);
  } finally {
    releaseBody();
    cleanup();
  }
});

test('stop grace waits for delayed 503 before response headers and requeues the same execution once', async () => {
  const { sessionId, taskId } = setup();
  let fetchEntered = false;
  let fetchCalls = 0;
  let releaseResponse!: () => void;
  const responseGate = new Promise<void>(resolve => { releaseResponse = resolve; });
  const fetchImpl = (async () => {
    fetchCalls += 1;
    if (fetchCalls > 1) throw new Error('unexpected second fetch before requeue');
    fetchEntered = true;
    await responseGate;
    return shutdown503Response();
  }) as typeof fetch;
  try {
    const controller = new OwnerCronController({ fetchImpl, baseUrl: 'http://127.0.0.1:4199' });
    const executionId = controller.submitManual(taskId)!.executionId;
    await waitUntil(() => fetchEntered);

    beginPreparingShutdown('grace-pre-response');
    let stopped = false;
    const stopping = controller.stop(5000).then(() => { stopped = true; });
    await sleep(30);
    assert.equal(stopped, false, 'stop waits inside the grace window before aborting');
    assert.equal(controller.getExecution(executionId)?.window_state, 'claimed');

    releaseResponse();
    await stopping;
    const row = controller.getExecution(executionId)!;
    assert.equal(row.window_state, 'ready');
    assert.equal(row.status, 'pending');
    assert.ok(row.claim_epoch > 1);
    assert.equal(row.id, executionId);

    resetShutdownGateForTests();
    setSessionRuntimeStatus(sessionId, 'idle');
    let runs = 0;
    const reopened = new OwnerCronController({
      ownerExecutor: async () => { runs += 1; return { output: 'ok' }; },
    });
    await reopened.pump();
    await waitUntil(() => reopened.getExecution(executionId)?.status === 'succeeded');
    await sleep(30);
    assert.equal(runs, 1);
    await reopened.stop(0);
  } finally {
    releaseResponse();
    cleanup();
  }
});

test('short drain grace closes as interrupted and a late 503 never requeues', async () => {
  const { sessionId, taskId } = setup();
  let started = false;
  let aborted = false;
  let release!: () => void;
  const lateGate = new Promise<void>(resolve => { release = resolve; });
  const controller = new OwnerCronController({
    ownerExecutor: async (ctx) => {
      started = true;
      ctx.signal.addEventListener('abort', () => { aborted = true; });
      await lateGate;
      throw new CronShutdownNotStartedError('late shutdown 503');
    },
  });
  try {
    const executionId = controller.submitManual(taskId)!.executionId;
    await waitUntil(() => started);
    beginPreparingShutdown('grace-expired');
    const startedAt = Date.now();
    await controller.stop(50);
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed < 700, `stop bounded by short drain grace (${elapsed}ms)`);
    assert.equal(aborted, true, 'run without handoff evidence aborts only after grace expires');
    const closed = controller.getExecution(executionId)!;
    assert.equal(closed.window_state, 'closed');
    assert.equal(closed.status, 'interrupted');
    assert.ok(closed.claim_epoch > 1);

    release();
    await sleep(40);
    const afterLate = controller.getExecution(executionId)!;
    assert.equal(afterLate.window_state, 'closed', 'late 503 must not move a closed row back to ready');
    assert.equal(afterLate.status, 'interrupted');
    assert.equal(afterLate.id, executionId);

    resetShutdownGateForTests();
    setSessionRuntimeStatus(sessionId, 'idle');
    let runs = 0;
    const reopened = new OwnerCronController({
      ownerExecutor: async () => { runs += 1; return { output: 'late run' }; },
    });
    await reopened.pump();
    await sleep(40);
    assert.equal(runs, 0, 'expired-claim run is never redispatched');
    assert.equal(reopened.getExecution(executionId)?.window_state, 'closed');
    await reopened.stop(0);
  } finally {
    release();
    cleanup();
  }
});

for (const evidence of ['generation_id', 'handoff_confirmed_at', 'message_receipt'] as const) {
  test(`runs with local ${evidence} evidence abort immediately on stop without redispatch`, async () => {
    const { db, sessionId, taskId } = setup();
    let started = false;
    let aborted = false;
    const controller = new OwnerCronController({
      ownerExecutor: async (ctx) => {
        started = true;
        const value = evidence === 'generation_id' ? 'gen-handoff' : 'handoff-receipt';
        db.prepare(`UPDATE cron_executions SET ${evidence} = ? WHERE id = ?`).run(value, ctx.executionId);
        await new Promise<void>((resolve) => {
          ctx.signal.addEventListener('abort', () => { aborted = true; resolve(); });
        });
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      },
    });
    try {
      const executionId = controller.submitManual(taskId)!.executionId;
      await waitUntil(() => started);
      beginPreparingShutdown(`handoff-${evidence}`);
      const startedAt = Date.now();
      await controller.stop(5000);
      const elapsed = Date.now() - startedAt;
      assert.equal(aborted, true);
      assert.ok(elapsed < 500, `handoff evidence aborts immediately instead of waiting grace (${elapsed}ms)`);
      const row = controller.getExecution(executionId)!;
      assert.equal(row.window_state, 'closed');
      assert.ok(['interrupted', 'failed'].includes(row.status));

      resetShutdownGateForTests();
      setSessionRuntimeStatus(sessionId, 'idle');
      let reruns = 0;
      const reopened = new OwnerCronController({
        ownerExecutor: async () => { reruns += 1; return { output: 'must not run' }; },
      });
      await reopened.pump();
      await sleep(20);
      assert.equal(reruns, 0, 'handoff-backed run is never redispatched after shutdown');
      assert.equal(reopened.getExecution(executionId)?.window_state, 'closed');
      await reopened.stop(0);
    } finally {
      cleanup();
    }
  });
}
