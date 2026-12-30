import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CronService as SdkCronService } from '@zerone-agent/agent-sdk';
import {
  acquireSessionLock,
  archiveCronExecution,
  archiveCronTaskExecutions,
  closeDb,
  createSession,
  getCronExecution,
  getCronExecutions,
  getDb,
  getSession,
  releaseSessionLock,
  updateSessionStatus,
  setCurrentAccountKey,
} from '@/lib/db';
import { StreamGenerationStore } from '@/lib/db/stream-generations';
import { OwnerCronController, type OwnerCronExecutor } from '@/lib/cron/owner-cron-controller';
import { createSessionBoundCronService } from '@/lib/cron/session-cron-service';
import { CronRuntime } from '@/lib/cron/cron-runtime';
import { SqliteCronStorage } from '@/lib/cron/cron-storage';
import { currentOwnerAccountId, effectiveSessionWorkspace } from '@/lib/cron/owner-context';
import { buildOwnedCronPrompt } from '@/lib/cron/owner-executor';
import { getStreamRegistry } from '@/lib/stream-registry';
import en from '@/i18n/en';
import zh from '@/i18n/zh';
import type { AgentRuntimeEvent } from '@/types';

let dataDir: string | undefined;
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop()!;
    try { await fn(); } catch { /* best effort cleanup */ }
  }
  getStreamRegistry().dispose();
  closeDb();
  if (dataDir) {
    fs.rmSync(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
});

export const TEST_ACCOUNT_A = JSON.stringify(['tenant-a', 'user-a']);

function useDb(): void {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-cron-owner-'));
  process.env.ZERONE_DATA_DIR = dataDir;
  getDb();
  setCurrentAccountKey(TEST_ACCOUNT_A);
}

function makeSession(title = 'Owner chat', wd = '/tmp/cron-owner-project') {
  const session = createSession(title, 'claude-sonnet-4-5', undefined, wd);
  getDb().prepare("UPDATE chat_sessions SET title = 'Original title', permission_profile = 'default' WHERE id = ?").run(session.id);
  return getSession(session.id)!;
}

function sessionWorkspace(sessionId: string): string {
  const row = getDb().prepare('SELECT sdk_cwd, working_directory, workspace_directory FROM chat_sessions WHERE id = ?').get(sessionId) as
    { sdk_cwd?: string | null; working_directory?: string | null; workspace_directory?: string | null };
  return effectiveSessionWorkspace(row);
}

function seedOwnerTask(opts: { sessionId: string; cron?: string; prompt?: string; oneShot?: boolean; accountId?: string; workspace?: string }): string {
  const id = crypto.randomUUID();
  getDb().prepare(`INSERT INTO cron_tasks (id, name, cron, prompt, created_at, enabled, owner_session_id, owner_account_id, owner_workspace, one_shot)
    VALUES (?, 'Daily check', ?, ?, ?, 1, ?, ?, ?, ?)`)
    .run(id, opts.cron ?? '*/5 * * * *', opts.prompt ?? '检查部署状态', Date.now(), opts.sessionId,
      opts.accountId ?? currentOwnerAccountId(), opts.workspace ?? sessionWorkspace(opts.sessionId), opts.oneShot ? 1 : 0);
  return id;
}

function makeController(executor: OwnerCronExecutor, extra: Record<string, unknown> = {}) {
  const controller = new OwnerCronController({ ownerExecutor: executor, ...extra });
  cleanups.push(() => controller.stop(50));
  return controller;
}

describe('Cron owning-session binding and compatibility', () => {
  it('binds per-run closure ownership before wake, isolates concurrent sessions, and rejects spoofed model input', async () => {
    useDb();
    const persisted: Array<Record<string, unknown>> = [];
    const fakeService = {
      createTask: async (task: Record<string, unknown>) => {
        persisted.push({ ...task });
        return `task-${persisted.length}`;
      },
      getTask: async (id: string) => ({ id, cron: '* * * * *', prompt: 'p', createdAt: 1 }),
    };
    const base = { list: async () => [] } as unknown as SdkCronService;
    const serviceA = createSessionBoundCronService(
      { sessionId: 'session-A', generationId: 'gen-A', accountId: 'acct-1', workspace: '/work/a', allowCreate: true }, base, fakeService as never,
    );
    const serviceB = createSessionBoundCronService(
      { sessionId: 'session-B', generationId: 'gen-B', accountId: 'acct-2', workspace: '/work/b', allowCreate: true }, base, fakeService as never,
    );

    const spoofed = { cron: '*/5 * * * *', prompt: 'run', ownerSessionId: 'evil-session' } as unknown as Parameters<typeof serviceA.create>[0];
    const [a, b] = await Promise.all([serviceA.create(spoofed), serviceB.create({ cron: '0 9 * * *', prompt: 'b' })]);
    assert.equal(a.id, 'task-1');
    assert.equal(b.id, 'task-2');
    assert.equal(persisted[0].ownerSessionId, 'session-A');
    assert.equal(persisted[0].ownerCreatedGenerationId, 'gen-A');
    assert.equal(persisted[0].ownerAccountId, 'acct-1');
    assert.equal(persisted[0].ownerWorkspace, '/work/a');
    assert.equal(persisted[1].ownerSessionId, 'session-B');

    const cronRunService = createSessionBoundCronService(
      { sessionId: 'session-A', generationId: 'gen-cron', accountId: 'acct-1', workspace: '/work/a', allowCreate: false }, base, fakeService as never,
    );
    await assert.rejects(cronRunService.create({ cron: '* * * * *', prompt: 'recursive' }), /recursive Cron/);
    assert.equal(persisted.length, 2);
  });

  it('keeps unowned tasks on the legacy coordinator/executor and never archives an owning session', async () => {
    useDb();
    const ownerSession = makeSession();
    const ownerTaskId = seedOwnerTask({ sessionId: ownerSession.id });
    const legacyTaskId = crypto.randomUUID();
    getDb().prepare("INSERT INTO cron_tasks (id, cron, prompt, created_at, enabled) VALUES (?, '* * * * *', 'legacy', ?, 1)")
      .run(legacyTaskId, Date.now());

    let legacyRuns = 0;
    let ownerRuns = 0;
    const runtime = new CronRuntime({
      executor: async (_task, executionId) => {
        legacyRuns++;
        getDb().prepare("UPDATE cron_executions SET session_id = 'legacy-hidden' WHERE id = ?").run(executionId);
        return { output: 'legacy out' };
      },
      ownerExecutor: async () => {
        ownerRuns++;
        return { output: 'owner out' };
      },
      isOwnerSessionBusy: () => false,
    });
    cleanups.push(() => runtime.stop({ drainMs: 100 }));
    await runtime.start();
    const ownerResult = await runtime.submit({ id: ownerTaskId, cron: '*/5 * * * *', prompt: '检查部署状态', createdAt: Date.now(), ownerSessionId: ownerSession.id } as unknown as Parameters<typeof runtime.submit>[0], Date.now());
    assert.equal((await runtime.waitForExecution(ownerResult.executionId)), undefined);
    const ownerRow = getCronExecution(ownerResult.executionId)!;
    assert.equal(ownerRow.status, 'succeeded');
    assert.equal(ownerRow.session_id, ownerSession.id);
    assert.equal(ownerRow.coalesced_count, 1);

    // Legacy task manual run goes through CronExecutionCoordinator -> headless executor.
    const legacyTask = (await runtime.storage.load()).find((t) => t.id === legacyTaskId)!;
    const legacyResult = await runtime.submit(legacyTask, Date.now());
    await runtime.waitForExecution(legacyResult.executionId);
    assert.equal(legacyRuns, 1);
    assert.equal(ownerRuns, 1);

    // Archive an owner-bound execution: execution hidden from history, real session untouched.
    const hiddenBefore = getDb().prepare('SELECT status, hidden FROM chat_sessions WHERE id = ?').get(ownerSession.id);
    archiveCronExecution(ownerRow.id);
    assert.deepEqual(getDb().prepare('SELECT status, hidden FROM chat_sessions WHERE id = ?').get(ownerSession.id), hiddenBefore);
    assert.equal(getCronExecution(ownerRow.id)!.archived, 1);
    assert.equal(getCronExecutions(ownerTaskId).length, 0);

    // Archive all for owner task also never archives session.
    archiveCronTaskExecutions(ownerTaskId);
    assert.deepEqual(getDb().prepare('SELECT status, hidden FROM chat_sessions WHERE id = ?').get(ownerSession.id), hiddenBefore);
  });

  it('fork/clone source never copies cron plans or binds them to a forked session', () => {
    const forkSource = fs.readFileSync(path.join(process.cwd(), 'src/lib/session-store/app-fork.ts'), 'utf8');
    assert.doesNotMatch(forkSource, /cron_tasks|cron_executions/);
  });
});

describe('Cron window accumulation, dedup, and per-session serialization', () => {
  it('merges due occurrences into one window while busy, dedups repeated scans, leaves new dues for the next round, and runs one at a time', async () => {
    useDb();
    const session = makeSession();
    const taskA = seedOwnerTask({ sessionId: session.id, prompt: '任务 A' });
    const taskB = seedOwnerTask({ sessionId: session.id, prompt: '任务 B' });
    const otherSession = makeSession('Other session');
    const taskC = seedOwnerTask({ sessionId: otherSession.id, oneShot: true, prompt: '一次性任务' });

    const clock = 1_000_000;
    let concurrent = 0;
    let maxConcurrent = 0;
    const calls: Array<{ taskId: string; count: number; windowStart: number | null }> = [];
    const gates: Array<() => void> = [];
    const controller = makeController(async (ctx) => {
      concurrent++;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      calls.push({ taskId: ctx.task.id, count: ctx.coalescedCount, windowStart: ctx.scheduledStart });
      ctx.confirmHandoff({ generationId: `gen-${calls.length}` });
      await new Promise<void>((resolve) => gates.push(resolve));
      concurrent--;
      return { output: `done ${ctx.task.id}` };
    }, { now: () => clock });

    // Hold the session lock for session S (real lock priority check).
    assert.equal(acquireSessionLock(session.id, 'user-lock', 'user', 300), true);
    try {
      // Session S is locked, so pump leaves windows open.
      const r1 = controller.recordDue(taskA, 10_000)!;
      assert.equal(controller.recordDue(taskA, 10_000), null); // duplicate scan same fire time
      controller.recordDue(taskA, 20_000);
      controller.recordDue(taskA, 30_000);
      assert.equal(controller.recordDue(taskA, 20_000), null); // older/replayed scan
      const rB = controller.recordDue(taskB, 12_000)!;
      const rC = controller.recordDue(taskC, 15_000)!;

      await controller.pump();
      assert.equal(calls.length, 1, 'session S busy keeps its windows unclaimed; other session may run');
      const sCallsBefore = calls.filter((c) => c.taskId === taskA || c.taskId === taskB).length;
      assert.equal(sCallsBefore, 0);
      // One-shot other session started one run.
      assert.equal(calls.length, 1);
      assert.equal(calls[0].taskId, taskC);

      const mergedA = controller.getExecution(r1.executionId)!;
      assert.equal(mergedA.coalesced_count, 3);
      assert.equal(mergedA.window_start_at, 10_000);
      assert.equal(mergedA.window_end_at, 30_000);
      assert.equal(mergedA.status, 'pending');
      assert.equal(controller.getExecution(rB.executionId)!.coalesced_count, 1);
      assert.equal(controller.getExecution(rC.executionId)!.coalesced_count, 1);

      // Release lock, complete one-shot C -> S should now run one window at a time.
      releaseSessionLock(session.id, 'user-lock');
      gates.shift()!(); // finish C
      await controller.waitForExecution(rC.executionId);
      await controller.pump();

      assert.equal(calls.length, 2);
      const firstS = calls[1];
      assert.equal(firstS.taskId, taskA); // earliest window_start_at (10_000 vs 12_000)
      assert.equal(firstS.count, 3);
      // While run A is active, due times go into a NEW open window, not run 1.
      const nextDue = controller.recordDue(taskA, 40_000)!;
      controller.recordDue(taskA, 50_000);
      assert.notEqual(nextDue.executionId, r1.executionId);
      assert.equal(controller.getExecution(r1.executionId)!.coalesced_count, 3);
      assert.equal(controller.getExecution(nextDue.executionId)!.coalesced_count, 2);
      // Repeated pump while A active does not start B or next A window concurrently.
      await controller.pump();
      assert.equal(calls.length, 2);

      gates.shift()!(); // finish A run 1
      await controller.waitForExecution(r1.executionId);
      const afterRun1 = getDb().prepare('SELECT last_confirmed_fire_at FROM cron_tasks WHERE id = ?').get(taskA) as { last_confirmed_fire_at: number };
      assert.equal(afterRun1.last_confirmed_fire_at, 30_000, 'watermark only covers handed-off window, not new due times');
      // Pump after A run 1 should start earliest remaining window on session S (B at 12k before next A at 40k).
      await controller.pump();
      assert.equal(calls.length, 3);
      assert.equal(calls[2].taskId, taskB);
      assert.equal(maxConcurrent, 1);

      gates.shift()!(); // finish B
      await controller.waitForExecution(rB.executionId);
      await controller.pump();
      assert.equal(calls.length, 4);
      assert.equal(calls[3].taskId, taskA);
      assert.equal(calls[3].count, 2);
      gates.shift()!();
      await controller.waitForExecution(nextDue.executionId);

      // One-shot task was disabled once handed off, and ran exactly once.
      const oneShotTask = getDb().prepare('SELECT enabled FROM cron_tasks WHERE id = ?').get(taskC) as { enabled: number };
      assert.equal(oneShotTask.enabled, 0);
      assert.equal(calls.filter((c) => c.taskId === taskC).length, 1);
      // Watermark advanced again once the second window was handed off.
      const confirmed = getDb().prepare('SELECT last_confirmed_fire_at FROM cron_tasks WHERE id = ?').get(taskA) as { last_confirmed_fire_at: number };
      assert.equal(confirmed.last_confirmed_fire_at, 50_000);
    } finally {
      releaseSessionLock(session.id, 'user-lock');
    }
  });

  it('uses prompt source tag and coalesced label for owner runs', () => {
    const prompt = buildOwnedCronPrompt({
      task: { id: 'task-1', cron: '*/5 * * * *', prompt: '检查', createdAt: 0, name: '定时检查' },
      executionId: 'exec-9',
      coalescedCount: 3,
      scheduledStart: 10,
      scheduledEnd: 30,
    });
    assert.match(prompt, /Cron/);
    assert.match(prompt, /合并 3 次/);
    assert.match(prompt, /task-1/);
    assert.match(prompt, /exec-9/);
    assert.match(prompt, /origin="cron"/);
  });
});

describe('Precise cancellation and user input priority', () => {
  it('withdraws an unclaimed window under lock contention and rejects stale claim/generation cancellation', async () => {
    useDb();
    const session = makeSession();
    const taskId = seedOwnerTask({ sessionId: session.id });
    let ran = 0;
    const controller = makeController(async () => { ran++; return { output: 'ran' }; });
    const rec = controller.recordDue(taskId, 10_000)!;
    const original = controller.getExecution(rec.executionId)!;

    // Wrong claim epoch or generation id cannot stop the execution.
    assert.equal(controller.cancelExecution(rec.executionId, { claimEpoch: original.claim_epoch + 99 }).cancelled, false);
    assert.equal(controller.getExecution(rec.executionId)!.status, 'pending');

    assert.equal(acquireSessionLock(session.id, 'u-lock', 'user', 300), true);
    await controller.pump();
    assert.equal(controller.getExecution(rec.executionId)!.window_state, 'open');

    // Cancel while contending for the lock (still unclaimed).
    const cancelled = controller.cancelExecution(rec.executionId);
    assert.equal(cancelled.cancelled, true);
    assert.equal(controller.getExecution(rec.executionId)!.status, 'interrupted');
    assert.equal(controller.getExecution(rec.executionId)!.window_state, 'closed');

    releaseSessionLock(session.id, 'u-lock');
    await controller.pump();
    assert.equal(ran, 0);
    // Subsequent user turn works without residual latch.
    const userCtrl = getStreamRegistry().register(session.id, () => new ReadableStream<AgentRuntimeEvent>({
      start(c) { c.enqueue({ type: 'text', data: 'user reply' }); c.close(); },
    }), { sdkSessionId: '' });
    assert.ok(userCtrl);
  });

  it('stops a claimed run before handoff and blocks late route generation registration via claim CAS', async () => {
    useDb();
    const session = makeSession();
    const taskId = seedOwnerTask({ sessionId: session.id });
    let entered!: () => void;
    const enteredP = new Promise<void>((r) => { entered = r; });
    let releaseLate!: () => void;
    let sawAbort = false;
    const controller = makeController(async (ctx) => {
      ctx.signal.addEventListener('abort', () => { sawAbort = true; });
      entered();
      await new Promise<void>((r) => { releaseLate = r; });
      return { output: 'too late' };
    }, { isSessionBusy: () => false });

    const rec = controller.recordDue(taskId, 10_000)!;
    await controller.pump();
    await enteredP;
    const claimed = controller.getExecution(rec.executionId)!;
    assert.equal(claimed.window_state, 'claimed');
    assert.equal(claimed.generation_id, null);

    const res = controller.cancelExecution(rec.executionId, { claimEpoch: claimed.claim_epoch });
    assert.equal(res.cancelled, true);
    assert.equal(sawAbort, true);
    releaseLate();
    await controller.waitForExecution(rec.executionId);
    assert.equal(controller.getExecution(rec.executionId)!.status, 'interrupted');

    // Late chat route registration with old claim epoch fails and rolls back G.
    assert.throws(() => {
      new StreamGenerationStore(getDb()).registerStreamGeneration(session.id, 'gen-late', Date.now(),
        { clientMessageId: claimed.input_client_message_id!, content: '[]' },
        { originKind: 'cron', cronExecution: { executionId: rec.executionId, claimEpoch: claimed.claim_epoch } });
    }, (err: unknown) => (err as { code?: string }).code === 'CRON_CLAIM_REVOKED');
    assert.equal(getDb().prepare('SELECT 1 FROM stream_generations WHERE generation_id = ?').get('gen-late'), undefined);

    // Real chat route also refuses with 409 before starting any model stream.
    const { POST } = await import('@/app/api/chat/route');
    const { NextRequest } = await import('next/server');
    const response = await POST(new NextRequest('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id: session.id,
        content: 'cron prompt',
        autoTrigger: true,
        cronExecution: {
          executionId: rec.executionId,
          taskId,
          claimEpoch: claimed.claim_epoch,
          clientMessageId: claimed.input_client_message_id!,
        },
      }),
    }));
    assert.equal(response.status, 409);
    const body = await response.json() as { code?: string; started?: boolean };
    assert.equal(body.code, 'CRON_CLAIM_REVOKED');
    assert.equal(body.started, false);

    // No latch: a fresh ordinary stream on the same session completes normally.
    const registry = getStreamRegistry();
    registry.register(session.id, () => new ReadableStream<AgentRuntimeEvent>({
      start(c) { c.enqueue({ type: 'text', data: 'after cancel' }); c.close(); },
    }), { sdkSessionId: '' });
    const snapshot = await registry.waitForCompletion(session.id);
    assert.equal(snapshot?.phase, 'completed');
  });

  it('aborts only the exact running Cron generation during model output without latching session abort', async () => {
    useDb();
    const session = makeSession();
    const taskId = seedOwnerTask({ sessionId: session.id });
    let cronAbortSignal: AbortSignal | undefined;
    let modelChunkEmitted = false;
    const controller = makeController(async () => ({ output: 'unused' }), { isSessionBusy: () => true });
    const rec2 = controller.recordDue(taskId, 20_000)!;
    getDb().prepare("UPDATE cron_executions SET window_state='claimed', status='running' WHERE id = ?").run(rec2.executionId);

    const registry = getStreamRegistry();
    let spyLatch = 0;
    const originalLatch = registry.interruptOrLatch.bind(registry);
    registry.interruptOrLatch = (...args: Parameters<typeof registry.interruptOrLatch>) => {
      spyLatch++;
      return originalLatch(...args);
    };
    try {
      const registered = registry.register(session.id, (ac) => {
        cronAbortSignal = ac.signal;
        return new ReadableStream<AgentRuntimeEvent>({
          start(streamController) {
            streamController.enqueue({ type: 'text', data: 'partial cron output' });
            modelChunkEmitted = true;
            ac.signal.addEventListener('abort', () => streamController.close(), { once: true });
          },
        });
      }, { sdkSessionId: '', generationId: 'cron-gen-1' });
      assert.equal(cronAbortSignal!.aborted, false);
      // Bind generation id atomically like the route does (row already claimed).
      getDb().prepare('UPDATE cron_executions SET generation_id = ?, handoff_confirmed_at = ? WHERE id = ?')
        .run(registered.generation.generationId, Date.now(), rec2.executionId);
      assert.equal(modelChunkEmitted, true);

      const cancelled = controller.cancelExecution(rec2.executionId, { generationId: 'cron-gen-1' });
      assert.equal(cancelled.cancelled, true);
      assert.equal(cronAbortSignal!.aborted, true);
      assert.equal(spyLatch, 0, 'must never use interruptOrLatch for Cron cancellation');
      assert.equal(controller.getExecution(rec2.executionId)!.status, 'interrupted');
    } finally {
      registry.interruptOrLatch = originalLatch;
    }

    // Next user message in the same session runs cleanly.
    registry.register(session.id, () => new ReadableStream<AgentRuntimeEvent>({
      start(c) { c.enqueue({ type: 'text', data: 'user next turn ok' }); c.close(); },
    }), { sdkSessionId: '' });
    const next = await registry.waitForCompletion(session.id);
    assert.equal(next?.phase, 'completed');
    assert.match(next?.finalMessageContent ?? next?.streamingContent ?? '', /user next turn ok/);
  });
});

describe('Owner pause safety, recovery of binding, and i18n', () => {
  it('pauses with visible reason on archive/delete/account/workspace drift, never falls back to hidden mode, and resumes when fixed', async () => {
    useDb();
    const session = makeSession();
    const taskId = seedOwnerTask({ sessionId: session.id });
    let runs = 0;
    const controller = makeController(async (ctx) => { runs++; ctx.confirmHandoff(); return { output: 'ok' }; }, { isSessionBusy: () => false });

    // Archived -> no new due window, pending existing window not dispatched, visible pause reason.
    const rec = controller.recordDue(taskId, 10_000)!;
    updateSessionStatus(session.id, 'archived');
    assert.equal(controller.recordDue(taskId, 20_000), null);
    await controller.pump();
    assert.equal(runs, 0);
    let stored = (await new SqliteCronStorage().load()).find((t) => t.id === taskId)!;
    assert.match(stored.ownerPauseReason ?? '', /OWNER_SESSION_ARCHIVED/);
    assert.equal(controller.getExecution(rec.executionId)!.status, 'pending');
    // No hidden fallback session created.
    const hiddenCount = getDb().prepare('SELECT COUNT(*) FROM chat_sessions WHERE hidden = 1').pluck().get() as number;
    assert.equal(hiddenCount, 0);

    // Restore active -> pause clears on pump and window executes in original session.
    updateSessionStatus(session.id, 'active');
    await controller.pump();
    await controller.waitForExecution(rec.executionId);
    assert.equal(runs, 1);
    assert.equal(controller.getExecution(rec.executionId)!.session_id, session.id);
    stored = (await new SqliteCronStorage().load()).find((t) => t.id === taskId)!;
    assert.equal(stored.ownerPauseReason, null);

    // Account drift.
    getDb().prepare("UPDATE cron_tasks SET owner_account_id = 'other-account' WHERE id = ?").run(taskId);
    await controller.pump();
    assert.equal(controller.recordDue(taskId, 30_000), null);
    stored = (await new SqliteCronStorage().load()).find((t) => t.id === taskId)!;
    assert.match(stored.ownerPauseReason ?? '', /OWNER_ACCOUNT_MISMATCH/);
    getDb().prepare('UPDATE cron_tasks SET owner_account_id = ? WHERE id = ?').run(currentOwnerAccountId(), taskId);
    await controller.pump();
    assert.equal((await new SqliteCronStorage().load()).find((t) => t.id === taskId)!.ownerPauseReason, null);

    // Workspace drift.
    const originalCwd = (getDb().prepare('SELECT sdk_cwd FROM chat_sessions WHERE id = ?').get(session.id) as { sdk_cwd: string }).sdk_cwd;
    getDb().prepare("UPDATE chat_sessions SET sdk_cwd = '/other/workspace' WHERE id = ?").run(session.id);
    await controller.pump();
    stored = (await new SqliteCronStorage().load()).find((t) => t.id === taskId)!;
    assert.match(stored.ownerPauseReason ?? '', /OWNER_WORKSPACE_MISMATCH/);
    assert.equal(controller.recordDue(taskId, 40_000), null);
    getDb().prepare('UPDATE chat_sessions SET sdk_cwd = ? WHERE id = ?').run(originalCwd, session.id);
    await controller.pump();

    // Deleted session (hard delete) -> paused OWNER_SESSION_DELETED.
    getDb().prepare('DELETE FROM chat_sessions WHERE id = ?').run(session.id);
    await controller.pump();
    stored = (await new SqliteCronStorage().load()).find((t) => t.id === taskId)!;
    assert.match(stored.ownerPauseReason ?? '', /OWNER_SESSION_DELETED/);
    assert.equal(runs, 1);
  });

  it('defines Chinese and English i18n strings for new Cron UI labels', () => {
    for (const key of ['cron.coalescedCount', 'cron.cancelExecution', 'cron.ownerPaused', 'cron.scheduledAt'] as const) {
      assert.ok(en[key], `en missing ${key}`);
      assert.ok(zh[key], `zh missing ${key}`);
      assert.ok(!zh[key].includes('Merged'), `zh should be localized for ${key}`);
    }
  });
});

describe('Additional owner semantics: recurring cancel vs schedule, open-window restart, POST binding', () => {
  it('cancel-current leaves a recurring task enabled and future periods can run; open windows survive restart', async () => {
    useDb();
    const session = makeSession();
    const taskId = seedOwnerTask({ sessionId: session.id });
    const c1 = makeController(async () => ({ output: 'first' }), { isSessionBusy: () => true });
    const first = c1.recordDue(taskId, 10_000)!;
    await c1.stop(50); // simulate shutdown with open pending window still persisted

    const seen: string[] = [];
    const c2 = makeController(async (ctx) => {
      seen.push(ctx.executionId);
      ctx.confirmHandoff();
      return { output: 'done' };
    }, { isSessionBusy: () => false });
    await c2.recoverOwnedWindows(); // open windows survive restart and pump
    await c2.waitForExecution(first.executionId);
    assert.deepEqual(seen, [first.executionId]);
    assert.equal(c2.getExecution(first.executionId)!.status, 'succeeded');

    // Cancel a future occurrence for current period: recurring task stays enabled.
    const next = c2.recordDue(taskId, 20_000)!;
    assert.equal(c2.cancelExecution(next.executionId).cancelled, true);
    assert.equal((getDb().prepare('SELECT enabled FROM cron_tasks WHERE id = ?').get(taskId) as { enabled: number }).enabled, 1);
    const later = c2.recordDue(taskId, 30_000)!;
    await c2.pump();
    await c2.waitForExecution(later.executionId);
    assert.equal(c2.getExecution(later.executionId)!.status, 'succeeded');
  });

  it('POST /api/cron binds ownership from server session facts (never spoofed account/workspace) and rejects archived owner', async () => {
    useDb();
    const session = makeSession('API owner', '/tmp/api-owner-ws');
    const { POST } = await import('@/app/api/cron/route');
    const createRes = await POST(new Request('http://localhost/api/cron', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cron: '*/10 * * * *', prompt: 'api cron', session_id: session.id, ownerAccountId: 'spoof', ownerWorkspace: '/spoof' }),
    }));
    assert.equal(createRes.status, 200);
    const { id } = await createRes.json() as { id: string };
    const row = getDb().prepare('SELECT owner_session_id, owner_account_id, owner_workspace FROM cron_tasks WHERE id = ?').get(id) as
      { owner_session_id: string; owner_account_id: string; owner_workspace: string };
    assert.equal(row.owner_session_id, session.id);
    assert.equal(row.owner_account_id, currentOwnerAccountId());
    assert.equal(row.owner_workspace, sessionWorkspace(session.id));

    // Clean up created task so global runtime stop in cleanup does not fire it.
    getDb().prepare('DELETE FROM cron_executions WHERE cron_task_id = ?').run(id);
    getDb().prepare('DELETE FROM cron_tasks WHERE id = ?').run(id);
    const { getCronRuntime } = await import('@/lib/cron/cron-runtime');
    cleanups.push(() => getCronRuntime().stop({ drainMs: 50 }));

    updateSessionStatus(session.id, 'archived');
    const archivedRes = await POST(new Request('http://localhost/api/cron', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cron: '*/10 * * * *', prompt: 'should fail', session_id: session.id }),
    }));
    assert.equal(archivedRes.status, 400);
  });
});

it('coalesces a tick received before SESSION_BUSY is returned', async () => {
  useDb();
  const id = seedOwnerTask({ sessionId: makeSession().id });
  const calls: number[] = [];
  const { CronSessionBusyError } = await import('@/lib/cron/owner-executor');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let first = true;
  let busy = false;
  const c = makeController(async ctx => {
    if (first) {
      first = false;
      await gate;
      throw new CronSessionBusyError();
    }
    calls.push(ctx.coalescedCount);
    return { output: 'ok' };
  }, { isSessionBusy: () => busy });
  c.recordDue(id, 60000);
  await c.pump();
  await new Promise(resolve => setImmediate(resolve));
  busy = true;
  c.recordDue(id, 120000);
  release();
  await new Promise(resolve => setImmediate(resolve));
  c.recordDue(id, 180000);
  busy = false;
  await c.pump();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [3]);
});

it('cancelling a manual run preserves the scheduled window', () => {
  useDb();
  const id = seedOwnerTask({ sessionId: makeSession().id });
  const c = makeController(async () => ({ output: 'ok' }), { isSessionBusy: () => true });
  const manual = c.submitManual(id)!;
  const scheduled = c.recordDue(id, Date.now() + 60000)!;
  c.cancelExecution(manual.executionId);
  assert.equal(c.getExecution(scheduled.executionId)?.status, 'pending');
  assert.notEqual(manual.executionId, scheduled.executionId);
});

it('timeout from an obsolete claim cannot stop the replacement generation', async () => {
  useDb();
  const sessionId = makeSession().id;
  const taskId = seedOwnerTask({ sessionId });
  const old = new OwnerCronController({ timeoutMs: 200, fetchImpl: async () => new Promise<Response>(() => {}) });
  const key = old.recordDue(taskId, 60000)!.executionId;
  await old.pump();
  const epoch = old.getExecution(key)!.claim_epoch;
  let signal!: AbortSignal;
  const next = new OwnerCronController({
    timeoutMs: 5000,
    fetchImpl: async (_, init) => {
      const { cronExecution } = JSON.parse(String(init?.body));
      getStreamRegistry().register(sessionId, ctrl => {
        signal = ctrl.signal;
        return new ReadableStream<AgentRuntimeEvent>({
          start(stream) { ctrl.signal.addEventListener('abort', () => stream.close()); },
        });
      }, { sdkSessionId: '', generationId: 'new-gen', originKind: 'cron',
        lifecycle: new StreamGenerationStore(getDb()), cronExecution });
      return new Promise<Response>(() => {});
    },
  });
  try {
    await next.recoverOwnedWindows();
    await new Promise(resolve => setTimeout(resolve, 350));
    assert.ok(next.getExecution(key)!.claim_epoch > epoch);
    assert.equal(signal.aborted, false);
  } finally {
    await next.stop(10);
    await old.stop(10);
  }
});
