import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import type { CronTask } from '@zerone-agent/agent-sdk';
import {
  closeDb,
  createSession,
  getDb,
  getPermissionRequest,
  getSession,
  setCurrentAccountKey,
  updateSessionStatus,
} from '@/lib/db';
import { getCurrentAccountKey } from '@/lib/db/users';
import { StreamGenerationStore } from '@/lib/db/stream-generations';
import { OwnerCronController, type OwnerCronExecutor } from '@/lib/cron/owner-cron-controller';
import { CronSessionBusyError } from '@/lib/cron/owner-executor';
import { executeHeadless } from '@/lib/cron/headless-executor';
import { CronScheduler } from '@/lib/cron/cron-scheduler';
import { SqliteCronStorage } from '@/lib/cron/cron-storage';
import { createSessionBoundCronService } from '@/lib/cron/session-cron-service';
import { currentOwnerAccountId, effectiveSessionWorkspace } from '@/lib/cron/owner-context';
import { getOwnerPauseReasonTranslationKey } from '@/lib/cron/owner-pause-reason';
import { registerOwnerCronWakeHandler, wakeOwnerCronTasks } from '@/lib/cron/owner-wake';
import { CronRuntime } from '@/lib/cron/cron-runtime';
import { getStreamRegistry } from '@/lib/stream-registry';
import { createCanUseToolHandler } from '@/lib/permission-policy';
import { resolvePendingPermission } from '@/lib/permission-registry';
import { resolvePermissionRequest } from '@/lib/db';
import en from '@/i18n/en';
import zh from '@/i18n/zh';
import type { AgentRuntimeEvent, PermissionRequestEvent } from '@/types';

const ACCOUNT_A = JSON.stringify(['tenant-a', 'user-a']);
const ACCOUNT_B = JSON.stringify(['tenant-b', 'user-b']);
const TOKEN = 'review-cron-token';

let dataDir: string | undefined;
let previousToken: string | undefined;
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop()!;
    try { await fn(); } catch { /* best effort */ }
  }
  getStreamRegistry().dispose();
  closeDb();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  dataDir = undefined;
  if (previousToken === undefined) delete process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
  else process.env.ZERONE_CRON_SHUTDOWN_TOKEN = previousToken;
  previousToken = undefined;
});

function useDb(): void {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-cron-review-'));
  process.env.ZERONE_DATA_DIR = dataDir;
  previousToken = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
  process.env.ZERONE_CRON_SHUTDOWN_TOKEN = TOKEN;
  getDb();
  setCurrentAccountKey(ACCOUNT_A);
}

function makeSession(title = 'Owner chat', wd = '/tmp/cron-owner-review') {
  const session = createSession(title, 'claude-sonnet-4-5', undefined, wd);
  return getSession(session.id)!;
}

function workspaceOf(sessionId: string): string {
  const row = getDb().prepare('SELECT sdk_cwd, working_directory, workspace_directory FROM chat_sessions WHERE id = ?').get(sessionId) as
    { sdk_cwd?: string | null; working_directory?: string | null; workspace_directory?: string | null };
  return effectiveSessionWorkspace(row);
}

function seedOwnerTask(sessionId: string, opts: { cron?: string; createdAt?: number } = {}): string {
  const id = crypto.randomUUID();
  getDb().prepare(`INSERT INTO cron_tasks (id, name, cron, prompt, created_at, enabled, owner_session_id, owner_account_id, owner_workspace)
    VALUES (?, 'Review task', ?, '检查状态', ?, 1, ?, ?, ?)`)
    .run(id, opts.cron ?? '* * * * *', opts.createdAt ?? Date.now(), sessionId, currentOwnerAccountId(), workspaceOf(sessionId));
  return id;
}

function makeController(executor?: OwnerCronExecutor, extra: Record<string, unknown> = {}) {
  const controller = new OwnerCronController({
    ...(executor ? { ownerExecutor: executor } : {}),
    isSessionBusy: () => false,
    ...extra,
  });
  cleanups.push(() => controller.stop(100));
  return controller;
}

async function waitFor(cond: () => boolean, timeoutMs = 1_000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 10));
  }
}

function delayedAccountSyncRequest(payload: { accountKey: string | null; launchId: string; serviceId: string; seq: number }) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const request = new Request('http://localhost/api/auth/current-account', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(payload),
  });
  Object.defineProperty(request, 'json', {
    value: async () => { await gate; return payload; },
  });
  return { request, release };
}

describe('Cron review blockers fixes', () => {
  it('1. merges new due points into an unhanded-off ready window (A×3, B×1, serial, no lost count)', async () => {
    useDb();
    // Same owning session: A and B tasks must serialize and A's ready window merges later dues.
    const session = makeSession('A', '/tmp/ws-a');
    const taskA = seedOwnerTask(session.id);
    const taskB = seedOwnerTask(session.id);
    const runs: Array<{ taskId: string; count: number; start: number; end: number }> = [];
    let failFirst = true;
    let activeInSession = 0;
    let maxConcurrent = 0;
    const controller = makeController(async (ctx) => {
      activeInSession += 1;
      maxConcurrent = Math.max(maxConcurrent, activeInSession);
      const start = Date.now();
      if (failFirst && ctx.task.id === taskA) {
        failFirst = false;
        activeInSession -= 1;
        throw new CronSessionBusyError();
      }
      await new Promise((r) => setTimeout(r, 25));
      runs.push({ taskId: ctx.task.id, count: ctx.coalescedCount, start, end: Date.now() });
      activeInSession -= 1;
      return { output: 'ok' };
    });

    const first = controller.recordDue(taskA, 1_000)!;
    await controller.pump();
    await waitFor(() => controller.getExecution(first.executionId)?.window_state === 'ready');
    // Two more due points arrive while the window sits in ready (not handed off).
    const d2 = controller.recordDue(taskA, 2_000)!;
    const d3 = controller.recordDue(taskA, 3_000)!;
    assert.equal(d2.executionId, first.executionId);
    assert.equal(d3.executionId, first.executionId);
    // B is inserted afterwards; pending windows for A remain a single row.
    const bRow = controller.recordDue(taskB, 4_000)!;

    await controller.pump();
    await controller.waitForExecution(first.executionId);
    await controller.waitForExecution(bRow.executionId);

    const rows = getDb().prepare('SELECT * FROM cron_executions WHERE cron_task_id IN (?, ?) ORDER BY rowid').all(taskA, taskB) as Array<{ cron_task_id: string; coalesced_count: number }>;
    assert.equal(rows.length, 2, 'exactly one execution row per task');
    const aRow = rows.find((r) => r.cron_task_id === taskA)!;
    assert.equal(aRow.coalesced_count, 3);
    assert.deepEqual(runs.map((r) => [r.taskId === taskA ? 'A' : 'B', r.count]), [['A', 3], ['B', 1]]);
    assert.ok(runs[0].end <= runs[1].start, 'runs are serial, never overlapping');
    assert.equal(maxConcurrent, 1);
  });

  it('2. recovery keeps awaitingEvidence (requeued=0) when generationId/handoff/receipt evidence exists but generation row is missing', async () => {
    useDb();
    const session = makeSession();
    const taskId = seedOwnerTask(session.id);
    const controller = makeController(async () => { throw new Error('must not dispatch'); }, { isSessionBusy: () => true });
    const rec = controller.recordDue(taskId, 5_000)!;
    const epoch = controller.getExecution(rec.executionId)!.claim_epoch + 1;
    getDb().prepare(`UPDATE cron_executions SET window_state='claimed', status='running', claim_epoch=?,
      generation_id='gen-lost-row', handoff_confirmed_at=?, message_receipt=? WHERE id=?`)
      .run(epoch, Date.now(), 'receipt-1', rec.executionId);

    const result = await controller.recoverOwnedWindows();
    assert.equal(result.requeued, 0);
    assert.equal(result.awaitingEvidence, 1);
    const after = controller.getExecution(rec.executionId)!;
    assert.equal(after.window_state, 'claimed');
    assert.equal(after.generation_id, 'gen-lost-row');
    assert.equal(after.status, 'running');

    // Receipt evidence alone (generation row absent) also must not redispatch.
    getDb().prepare(`UPDATE cron_executions SET generation_id=NULL, handoff_confirmed_at=NULL, message_receipt='receipt-only' WHERE id=?`).run(rec.executionId);
    const second = await controller.recoverOwnedWindows();
    assert.equal(second.requeued, 0);
    assert.equal(second.awaitingEvidence, 1);
    assert.equal(controller.getExecution(rec.executionId)!.window_state, 'claimed');

    // Provably pre-handoff (none of the three evidences) is re-queued on same row with bumped epoch.
    getDb().prepare(`UPDATE cron_executions SET message_receipt=NULL WHERE id=?`).run(rec.executionId);
    const third = await controller.recoverOwnedWindows();
    assert.equal(third.requeued, 1);
    const requeued = controller.getExecution(rec.executionId)!;
    assert.equal(requeued.window_state, 'ready');
    assert.equal(requeued.id, rec.executionId);
    assert.ok(requeued.claim_epoch > epoch);
  });

  it('3. timeout interrupts exact DB-bound generation by executionId+claimEpoch while HTTP receipt is still pending, and next user turn is clean', async () => {
    useDb();
    const session = makeSession();
    const taskId = seedOwnerTask(session.id);
    const genId = 'cron-timeout-bound-gen';
    let streamAborted = false;
    const controller = makeController(undefined, {
      timeoutMs: 80,
      fetchImpl: async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { cronExecution: { executionId: string; claimEpoch: number } };
        const exec = controller.getExecution(body.cronExecution.executionId)!;
        new StreamGenerationStore(getDb()).registerStreamGeneration(
          session.id, genId, Date.now(),
          { clientMessageId: exec.input_client_message_id!, content: '[]' },
          { originKind: 'cron', cronExecution: { executionId: exec.id, claimEpoch: body.cronExecution.claimEpoch } },
        );
        getStreamRegistry().register(session.id, (ac) => new ReadableStream<AgentRuntimeEvent>({
          start(c) {
            ac.signal.addEventListener('abort', () => { streamAborted = true; try { c.close(); } catch { /* closed */ } }, { once: true });
          },
        }), { sdkSessionId: '', generationId: genId });
        // Simulate a hung HTTP receipt that ignores abort entirely.
        return new Promise<Response>(() => {});
      },
    });
    const rec = controller.recordDue(taskId, 6_000)!;
    const started = Date.now();
    await controller.pump();
    const terminal = await controller.waitForExecution(rec.executionId, 2_000);
    assert.ok(terminal);
    assert.equal(terminal!.status, 'timeout');
    assert.equal(terminal!.window_state, 'closed');
    assert.ok(Date.now() - started < 1_000, 'timeout row settled promptly despite hung receipt');
    await waitFor(() => streamAborted);
    assert.equal(streamAborted, true);
    assert.equal(
      getStreamRegistry().getActiveGenerationSnapshots().some((s) => s.sessionId === session.id && s.generationId === genId),
      false,
      'timed-out Cron stream is no longer active',
    );

    // Next user turn on same session runs to completion without latch or residue.
    const user = getStreamRegistry().register(session.id, () => new ReadableStream<AgentRuntimeEvent>({
      start(c) { c.enqueue({ type: 'text', data: 'user next turn' }); c.close(); },
    }), { sdkSessionId: '' });
    assert.ok(user);
    const userTerminal = await getStreamRegistry().waitForCompletion(session.id);
    assert.equal(userTerminal?.phase, 'completed');
  });

  it('4. trusted Electron account sync drives logout/switchB/restoreA; claim & stream registration re-check account', async () => {
    useDb();
    const { POST: syncAccount } = await import('@/app/api/auth/current-account/route');
    let eventSeq = 0;
    const callSync = (accountKey: string | null, authorized = true) => {
      const seq = ++eventSeq;
      return syncAccount(new Request('http://localhost/api/auth/current-account', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(authorized ? { Authorization: `Bearer ${TOKEN}` } : {}) },
        body: JSON.stringify({ accountKey, launchId: 'review-sync-launch-4', serviceId: '1', seq }),
      }));
    };

    // Untrusted caller cannot write account state.
    const unauthorized = await callSync(ACCOUNT_B, false);
    assert.equal(unauthorized.status, 401);
    assert.equal(currentOwnerAccountId(), ACCOUNT_A);

    // POST /api/cron rejects session-bound creation while account not ready.
    const session = makeSession();
    await callSync(null);
    assert.equal(getCurrentAccountKey(), null);
    assert.equal(currentOwnerAccountId(), null);
    const { POST: createCron } = await import('@/app/api/cron/route');
    const unreadyCreate = await createCron(new Request('http://localhost/api/cron', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: session.id, cron: '* * * * *', prompt: 'p' }),
    }));
    assert.equal(unreadyCreate.status, 400);

    // A creates task; logout -> zero runs; switch B -> zero runs; switch back A -> resumes.
    await callSync(ACCOUNT_A);
    const taskId = seedOwnerTask(session.id);
    const ranAccounts: string[] = [];
    const controller = makeController(async () => {
      ranAccounts.push(currentOwnerAccountId()!);
      return { output: 'done' };
    });
    const rec1 = controller.recordDue(taskId, 10_000)!;
    await controller.pump();
    await controller.waitForExecution(rec1.executionId, 2_000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(ranAccounts.length, 1);

    // Second due cycle recorded while A active, then trusted logout must complete
    // before the next pump/executor preflight can dispatch it.
    const rec2 = controller.recordDue(taskId, 20_000)!;
    const logout = await callSync(null);
    assert.equal(logout.status, 200);
    assert.equal(getCurrentAccountKey(), null);
    await controller.pump();
    assert.equal(ranAccounts.length, 1, 'logged-out account must have zero dispatches');
    let pause = getDb().prepare('SELECT owner_pause_reason FROM cron_tasks WHERE id = ?').get(taskId) as { owner_pause_reason: string | null };
    assert.match(pause.owner_pause_reason ?? '', /^OWNER_ACCOUNT_UNAVAILABLE/);

    await callSync(ACCOUNT_B);
    await controller.pump();
    assert.equal(ranAccounts.length, 1, 'switched account B must have zero dispatches');
    pause = getDb().prepare('SELECT owner_pause_reason FROM cron_tasks WHERE id = ?').get(taskId) as { owner_pause_reason: string | null };
    assert.match(pause.owner_pause_reason ?? '', /^OWNER_ACCOUNT_MISMATCH/);

    await callSync(ACCOUNT_A);
    await controller.pump();
    await controller.waitForExecution(rec2.executionId, 2_000);
    assert.deepEqual(ranAccounts, [ACCOUNT_A, ACCOUNT_A]);
    pause = getDb().prepare('SELECT owner_pause_reason FROM cron_tasks WHERE id = ?').get(taskId) as { owner_pause_reason: string | null };
    assert.equal(pause.owner_pause_reason, null);
  });

  it('4b. account switch before stream registration fails CAS and chat route with CRON_ACCOUNT_CHANGED', async () => {
    useDb();
    const session = makeSession();
    const taskId = seedOwnerTask(session.id);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const controller = makeController(async () => { await gate; return { output: 'ok' }; });
    const rec = controller.recordDue(taskId, 30_000)!;
    await controller.pump();
    const claimed = controller.getExecution(rec.executionId)!;
    assert.equal(claimed.window_state, 'claimed');

    setCurrentAccountKey(ACCOUNT_B);
    assert.throws(() => {
      new StreamGenerationStore(getDb()).registerStreamGeneration(
        session.id, 'gen-after-switch', Date.now(),
        { clientMessageId: claimed.input_client_message_id!, content: '[]' },
        { originKind: 'cron', cronExecution: { executionId: rec.executionId, claimEpoch: claimed.claim_epoch } },
      );
    }, (err: unknown) => (err as { code?: string }).code === 'CRON_ACCOUNT_CHANGED');
    assert.equal(getDb().prepare('SELECT 1 FROM stream_generations WHERE generation_id = ?').get('gen-after-switch'), undefined);

    const { POST } = await import('@/app/api/chat/route');
    const { NextRequest } = await import('next/server');
    const response = await POST(new NextRequest('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id: session.id,
        content: 'cron',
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
    assert.equal(body.code, 'CRON_ACCOUNT_CHANGED');
    assert.equal(body.started, false);
    release();
    await controller.waitForExecution(rec.executionId, 1_000);
  });

  it('4c. pre-handoff CRON_ACCOUNT_CHANGED from chat route requeues window to ready and pauses task', async () => {
    useDb();
    const session = makeSession();
    const taskId = seedOwnerTask(session.id);
    const controller = makeController(undefined, {
      fetchImpl: async () => {
        setCurrentAccountKey(ACCOUNT_B);
        return new Response(JSON.stringify({
          error: 'Owning account changed before Cron registration',
          code: 'CRON_ACCOUNT_CHANGED',
          started: false,
        }), { status: 409, headers: { 'Content-Type': 'application/json' } });
      },
    });
    const rec = controller.recordDue(taskId, 50_000)!;
    await controller.pump();
    await waitFor(() => {
      const row = controller.getExecution(rec.executionId);
      const task = getDb().prepare('SELECT owner_pause_reason FROM cron_tasks WHERE id = ?').get(taskId) as { owner_pause_reason: string | null };
      return row?.window_state === 'ready' && (task.owner_pause_reason ?? '').startsWith('OWNER_ACCOUNT_MISMATCH');
    });
    const row = controller.getExecution(rec.executionId)!;
    assert.equal(row.status, 'pending');
    assert.equal(row.generation_id, null);
    assert.equal(row.coalesced_count, 1);
    assert.ok(row.claim_epoch > 1);
  });

  it('4d. executor preflight re-checks account after claim; microtask logout cannot dispatch', async () => {
    useDb();
    const session = makeSession();
    const taskId = seedOwnerTask(session.id);
    let calls = 0;
    const controller = makeController(async () => { calls++; return { output: 'must not run' }; });
    const rec = controller.recordDue(taskId, 40_000)!;
    // Logout happens after the synchronous claim but before the executor-start preflight microtask.
    queueMicrotask(() => setCurrentAccountKey(ACCOUNT_B));
    await controller.pump();
    await waitFor(() => {
      const row = controller.getExecution(rec.executionId);
      const task = getDb().prepare('SELECT owner_pause_reason FROM cron_tasks WHERE id = ?').get(taskId) as { owner_pause_reason: string | null };
      return row?.window_state === 'ready' && (task.owner_pause_reason ?? '').startsWith('OWNER_ACCOUNT_MISMATCH');
    });
    assert.equal(calls, 0, 'executor must not start after account switched');
    const row = controller.getExecution(rec.executionId)!;
    assert.equal(row.status, 'pending');
    assert.equal(row.generation_id, null);
    assert.equal(row.coalesced_count, 1);
  });

  it('4e. account key persisted by a previous launch/boot stays unavailable until re-synced this launch', async () => {
    useDb();
    const { POST: syncAccount } = await import('@/app/api/auth/current-account/route');
    let eventSeq = 0;
    const callSync = (accountKey: string | null) => {
      const seq = ++eventSeq;
      return syncAccount(new Request('http://localhost/api/auth/current-account', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ accountKey, launchId: 'review-sync-launch-4e', serviceId: '1', seq }),
      }));
    };
    const session = makeSession();
    const taskId = seedOwnerTask(session.id);
    const execId = crypto.randomUUID();
    getDb().prepare(`INSERT INTO cron_executions
      (id, cron_task_id, session_id, prompt, status, scheduled_fire_time, window_state, window_start_at, window_end_at, coalesced_count, claim_epoch, input_client_message_id)
      VALUES (?, ?, ?, 'persisted due', 'pending', 10000, 'open', 10000, 10000, 1, 1, 'temp-persisted')`)
      .run(execId, taskId, session.id);
    // Simulate SQLite state left from a previous server process launch.
    getDb().prepare(`UPDATE settings SET value = 'previous-server-launch' WHERE key = 'current_account_launch_id'`).run();
    assert.equal(getCurrentAccountKey(), null);
    assert.equal(currentOwnerAccountId(), null);
    const ranAccounts: string[] = [];
    const controller = makeController(async () => { ranAccounts.push(currentOwnerAccountId()!); return { output: 'ok' }; });

    // Unsynced launch: zero dispatch and visible OWNER_ACCOUNT_UNAVAILABLE pause.
    await controller.pump();
    assert.equal(ranAccounts.length, 0);
    let pause = getDb().prepare('SELECT owner_pause_reason FROM cron_tasks WHERE id = ?').get(taskId) as { owner_pause_reason: string | null };
    assert.match(pause.owner_pause_reason ?? '', /^OWNER_ACCOUNT_UNAVAILABLE/);
    // Generation registration CAS also rejects the stale previous-launch account.
    assert.throws(() => {
      new StreamGenerationStore(getDb()).registerStreamGeneration(session.id, 'stale-launch-gen', Date.now(),
        { clientMessageId: 'temp-persisted', content: '[]' },
        { originKind: 'cron', cronExecution: { executionId: execId, claimEpoch: 1 } });
    }, (err: unknown) => (err as { code?: string }).code === 'CRON_ACCOUNT_CHANGED');

    // Switching to B this launch still cannot run A's task.
    await callSync(ACCOUNT_B);
    await controller.pump();
    assert.equal(ranAccounts.length, 0);
    pause = getDb().prepare('SELECT owner_pause_reason FROM cron_tasks WHERE id = ?').get(taskId) as { owner_pause_reason: string | null };
    assert.match(pause.owner_pause_reason ?? '', /^OWNER_ACCOUNT_MISMATCH/);

    // Confirming A this launch dispatches the persisted window exactly once.
    await callSync(ACCOUNT_A);
    await controller.pump();
    const terminal = await controller.waitForExecution(execId, 2_000);
    assert.equal(terminal?.status, 'succeeded');
    assert.deepEqual(ranAccounts, [ACCOUNT_A]);
    pause = getDb().prepare('SELECT owner_pause_reason FROM cron_tasks WHERE id = ?').get(taskId) as { owner_pause_reason: string | null };
    assert.equal(pause.owner_pause_reason, null);
  });

  it('4f. cancel with an obsolete claim epoch cannot abort the replacement generation', () => {
    useDb();
    const session = makeSession();
    const taskId = seedOwnerTask(session.id);
    const controller = makeController(async () => ({ output: 'ok' }), { isSessionBusy: () => true });
    const rec = controller.recordDue(taskId, 60_000)!;
    getDb().prepare(`UPDATE cron_executions SET window_state = 'claimed', status = 'running', claim_epoch = 5,
      session_id = ?, generation_id = 'replacement-gen', handoff_confirmed_at = ? WHERE id = ?`)
      .run(session.id, Date.now(), rec.executionId);
    let signal!: AbortSignal;
    getStreamRegistry().register(session.id, (ctrl) => {
      signal = ctrl.signal;
      return new ReadableStream<AgentRuntimeEvent>({
        start(stream) { ctrl.signal.addEventListener('abort', () => { try { stream.close(); } catch { /* closed */ } }); },
      });
    }, { sdkSessionId: '', generationId: 'replacement-gen' });

    const stale = controller.cancelExecution(rec.executionId, { claimEpoch: 2 });
    assert.equal(stale.cancelled, false);
    assert.equal(signal.aborted, false);
    assert.equal(controller.getExecution(rec.executionId)?.status, 'running');

    // Current epoch still stops the exact bound generation.
    const fresh = controller.cancelExecution(rec.executionId, { claimEpoch: 5 });
    assert.equal(fresh.cancelled, true);
    assert.equal(signal.aborted, true);
  });

  it('4g. delayed old A sync after logout is rejected by seq and leaves logout/pause with zero dispatch', async () => {
    useDb();
    const { POST: syncAccount } = await import('@/app/api/auth/current-account/route');
    const session = makeSession();
    const taskId = seedOwnerTask(session.id);
    let runs = 0;
    const controller = makeController(async () => { runs++; return { output: 'ok' }; });
    const rec = controller.recordDue(taskId, 80_000)!;

    const missingMetadata = await syncAccount(new Request('http://localhost/api/auth/current-account', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ accountKey: ACCOUNT_A }),
    }));
    assert.equal(missingMetadata.status, 400);

    const old = delayedAccountSyncRequest({ accountKey: ACCOUNT_A, launchId: 'review-order-launch', serviceId: '1', seq: 1 });
    const oldPromise = syncAccount(old.request);
    const logout = await syncAccount(new Request('http://localhost/api/auth/current-account', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ accountKey: null, launchId: 'review-order-launch', serviceId: '1', seq: 2 }),
    }));
    assert.equal(logout.status, 200);
    assert.equal((await logout.json() as { applied?: boolean }).applied, true);
    old.release();
    const stale = await oldPromise;
    assert.equal(stale.status, 409);
    assert.equal((await stale.json() as { applied?: boolean; code?: string }).code, 'STALE_ACCOUNT_SYNC');
    assert.equal(currentOwnerAccountId(), null);
    await controller.pump();
    assert.equal(runs, 0, 'stale A sync must not dispatch after logout');
    assert.equal(controller.getExecution(rec.executionId)?.status, 'pending');
    const pause = getDb().prepare('SELECT owner_pause_reason FROM cron_tasks WHERE id = ?').get(taskId) as { owner_pause_reason: string | null };
    assert.match(pause.owner_pause_reason ?? '', /^OWNER_ACCOUNT_UNAVAILABLE/);
  });

  it('4h. delayed old A sync after switch B is rejected by seq and leaves B/pause with zero dispatch', async () => {
    useDb();
    const { POST: syncAccount } = await import('@/app/api/auth/current-account/route');
    const session = makeSession();
    const taskId = seedOwnerTask(session.id);
    let runs = 0;
    const controller = makeController(async () => { runs++; return { output: 'ok' }; });
    const rec = controller.recordDue(taskId, 85_000)!;

    const old = delayedAccountSyncRequest({ accountKey: ACCOUNT_A, launchId: 'review-order-launch-b', serviceId: '1', seq: 1 });
    const oldPromise = syncAccount(old.request);
    const switched = await syncAccount(new Request('http://localhost/api/auth/current-account', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ accountKey: ACCOUNT_B, launchId: 'review-order-launch-b', serviceId: '1', seq: 2 }),
    }));
    assert.equal(switched.status, 200);
    old.release();
    const stale = await oldPromise;
    assert.equal(stale.status, 409);
    assert.equal(currentOwnerAccountId(), ACCOUNT_B);
    await controller.pump();
    assert.equal(runs, 0, 'stale A sync must not dispatch after switch B');
    assert.equal(controller.getExecution(rec.executionId)?.status, 'pending');
    const pause = getDb().prepare('SELECT owner_pause_reason FROM cron_tasks WHERE id = ?').get(taskId) as { owner_pause_reason: string | null };
    assert.match(pause.owner_pause_reason ?? '', /^OWNER_ACCOUNT_MISMATCH/);
  });

  it('4i. explicit generationId must strictly match bound generation; unbound window does not match', () => {
    useDb();
    const session = makeSession();
    const taskId = seedOwnerTask(session.id);
    const controller = makeController(async () => ({ output: 'ok' }), { isSessionBusy: () => true });
    const rec = controller.recordDue(taskId, 88_000)!;

    assert.equal(controller.cancelExecution(rec.executionId, { generationId: 'gen-not-bound' }).cancelled, false);
    let row = controller.getExecution(rec.executionId)!;
    assert.equal(row.generation_id, null);
    assert.equal(row.status, 'pending');
    assert.equal(row.window_state, 'open');

    getDb().prepare(`UPDATE cron_executions SET window_state = 'claimed', status = 'running', claim_epoch = 2,
      generation_id = 'gen-bound' WHERE id = ?`).run(rec.executionId);
    assert.equal(controller.cancelExecution(rec.executionId, { generationId: 'gen-other' }).cancelled, false);
    assert.equal(controller.cancelExecution(rec.executionId, { generationId: '' }).cancelled, false);
    row = controller.getExecution(rec.executionId)!;
    assert.equal(row.status, 'running');

    assert.equal(controller.cancelExecution(rec.executionId, { generationId: 'gen-bound' }).cancelled, true);
    assert.equal(controller.getExecution(rec.executionId)?.status, 'interrupted');
  });

  it('4j. cancel immediately after pump or a revoked claim never enters the executor', async () => {
    useDb();
    const session = makeSession();
    const taskId = seedOwnerTask(session.id);
    let calls = 0;
    const controller = makeController(async () => { calls++; return { output: 'ok' }; });

    const rec = controller.recordDue(taskId, 90_000)!;
    const pumpPromise = controller.pump();
    const claimed = controller.getExecution(rec.executionId)!;
    assert.equal(claimed.window_state, 'claimed');
    const cancelled = controller.cancelExecution(rec.executionId, { claimEpoch: claimed.claim_epoch });
    assert.equal(cancelled.cancelled, true);
    await pumpPromise;
    await controller.waitForExecution(rec.executionId, 1_000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 0, 'cancel right after pump must skip executor');
    assert.equal(controller.getExecution(rec.executionId)?.status, 'interrupted');

    // Non-current claim (epoch changed before preflight) also skips executor.
    const rec2 = controller.recordDue(taskId, 95_000)!;
    const pumpPromise2 = controller.pump();
    const claimed2 = controller.getExecution(rec2.executionId)!;
    assert.equal(claimed2.window_state, 'claimed');
    getDb().prepare('UPDATE cron_executions SET claim_epoch = claim_epoch + 1 WHERE id = ?').run(rec2.executionId);
    await pumpPromise2;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 0, 'revoked claim must skip executor');
  });

  it('4k. Electron account sync carries launch/service/seq and re-syncs on every service ready', () => {
    const mainSrc = fs.readFileSync(path.resolve(process.cwd(), 'electron/main.ts'), 'utf8');
    assert.match(mainSrc, /accountSyncLaunchId/);
    assert.match(mainSrc, /accountSyncSeq/);
    assert.match(mainSrc, /activeAccountSyncServiceEpoch/);
    assert.match(mainSrc, /launchId: metadata\.launchId/);
    assert.match(mainSrc, /serviceId: metadata\.serviceId/);
    assert.match(mainSrc, /seq: metadata\.seq/);
    assert.match(mainSrc, /syncTrustedAccountForServiceReady/);
    assert.match(mainSrc, /enforceTrustedAccountSyncBlock/);
    const activateIdx = mainSrc.indexOf("app.on('activate'");
    const activateBlock = mainSrc.slice(activateIdx, mainSrc.indexOf("app.on('before-quit'", activateIdx));
    assert.match(activateBlock, /markServerServiceReady\(port\)/);
    assert.match(activateBlock, /initializeAuthenticationAfterServerReady\(\)/);

    const snapshotStart = mainSrc.indexOf('function getAccountSyncStateSnapshot');
    const snapshotEnd = mainSrc.indexOf('async function enforceTrustedAccountSyncBlock', snapshotStart);
    const snapshotFnSrc = mainSrc.slice(snapshotStart, snapshotEnd).replace(': AuthAccountSyncStateSnapshot', '');
    const settled = { revision: 7, requestSeq: 5, accountKey: ACCOUNT_A };
    const readSnapshot = new Function(
      'accountSyncSettledRevision',
      'latestAccountSyncSettled',
      'latestAccountSyncRequestedSeq',
      `${snapshotFnSrc}; return getAccountSyncStateSnapshot();`,
    );
    const snapshot = readSnapshot(7, settled, 9) as {
      revision: number;
      latest: typeof settled;
      latestRequestSeq: number;
    };
    assert.equal(snapshot.latestRequestSeq, 9, 'snapshot exposes in-flight latest requested seq so renderer rejects stale settled receipt');
    assert.equal(snapshot.latest?.requestSeq, 5);
  });

  it('4l. service-ready sync treats wrong seq/accountKey receipts as failure, blocks null, and retries', async () => {
    const mainSrc = fs.readFileSync(path.resolve(process.cwd(), 'electron/main.ts'), 'utf8');
    const start = mainSrc.indexOf('interface TrustedAccountSyncResult');
    const end = mainSrc.indexOf('function markServerServiceReady');
    assert.ok(start >= 0 && end > start, 'account sync functions present in electron/main.ts');
    const compiled = ts.transpileModule(`${mainSrc.slice(start, end)}\nreturn { syncTrustedAccountForServiceReady };`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    }).outputText;

    const runCase = async (badReceipt: { seqOffset: number; accountKeyOverride?: string }) => {
      const requests: Array<{ accountKey: unknown; seq: number }> = [];
      let desiredCount = 0;
      const server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (chunk) => { raw += String(chunk); });
        req.on('end', () => {
          const body = JSON.parse(raw) as { accountKey: string | null; seq: number; launchId: string; serviceId: string };
          requests.push({ accountKey: body.accountKey, seq: body.seq });
          let responseBody: Record<string, unknown>;
          if (body.accountKey === null) {
            responseBody = { ok: true, applied: true, accountKey: null, seq: body.seq, launchId: body.launchId, serviceId: body.serviceId };
          } else {
            desiredCount += 1;
            responseBody = desiredCount === 1
              ? {
                  ok: true, applied: true,
                  accountKey: badReceipt.accountKeyOverride ?? body.accountKey,
                  seq: body.seq + badReceipt.seqOffset,
                  launchId: body.launchId, serviceId: body.serviceId,
                }
              : { ok: true, applied: true, accountKey: body.accountKey, seq: body.seq, launchId: body.launchId, serviceId: body.serviceId };
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(responseBody));
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP server address');
      try {
        const factory = new Function('require', 'Buffer', 'console', `
          let serverPort = ${address.port};
          const isDev = false;
          const cronShutdownToken = 'review-cron-token';
          const accountSyncLaunchId = '0000000000001-review-launch';
          let accountSyncSeq = 0;
          let accountSyncServiceEpoch = 1;
          let activeAccountSyncServiceEpoch = 1;
          let latestAccountSyncRequestedSeq = 0;
          const authState = { status: 'authenticated', user: { tenant_id: 'tenant-a', id: 'user-a' } };
          function getAuthState() { return authState; }
          ${compiled}
        `);
        const api = factory((name: string) => {
          if (name === 'http') return http;
          throw new Error(`Unexpected require: ${name}`);
        }, Buffer, console) as { syncTrustedAccountForServiceReady: () => Promise<void> };
        await api.syncTrustedAccountForServiceReady();
      } finally {
        await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
      }
      return requests;
    };

    const wrongSeq = await runCase({ seqOffset: 1 });
    assert.deepEqual(wrongSeq.map((r) => r.accountKey), [ACCOUNT_A, null, ACCOUNT_A], 'wrong-seq receipt must block null and retry A');
    assert.ok(wrongSeq[0].seq < wrongSeq[1].seq && wrongSeq[1].seq < wrongSeq[2].seq);

    const wrongAccountKey = await runCase({ seqOffset: 0, accountKeyOverride: ACCOUNT_B });
    assert.deepEqual(wrongAccountKey.map((r) => r.accountKey), [ACCOUNT_A, null, ACCOUNT_A], 'wrong-accountKey receipt must block null and retry A');
    assert.ok(wrongAccountKey[0].seq < wrongAccountKey[1].seq && wrongAccountKey[1].seq < wrongAccountKey[2].seq);
  });

  it('5. legacy hidden Cron and owner-bound Cron both pass allowCreate=false; ordinary chat allows creation', async () => {
    useDb();
    const hiddenSession = makeSession('Legacy hidden');
    getDb().prepare('UPDATE chat_sessions SET hidden = 1 WHERE id = ?').run(hiddenSession.id);
    const bodies: Array<Record<string, unknown>> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      bodies.push(body);
      if (url.endsWith('/api/chat/sessions')) {
        return new Response(JSON.stringify({ session: { id: hiddenSession.id } }), { status: 200 });
      }
      return new Response('stop here', { status: 500 });
    }) as typeof fetch;
    try {
      const execId = crypto.randomUUID();
      getDb().prepare(`INSERT INTO cron_executions (id, cron_task_id, prompt, status, started_at) VALUES (?, ?, 'p', 'pending', ?)`)
        .run(execId, 'legacy-task', '2026-01-01 00:00:00');
      await executeHeadless({ id: 'legacy-task', name: 'legacy', cron: '* * * * *', prompt: 'p', createdAt: Date.now() } as CronTask, execId, new AbortController().signal)
        .catch(() => {});
    } finally {
      globalThis.fetch = originalFetch;
    }
    const chatBody = bodies.find((b) => b.content === 'p');
    assert.ok(chatBody);
    assert.equal(chatBody.cronRun, true);
    assert.equal(chatBody.autoTrigger, true);

    // Owner-bound and legacy cronOrigin closures both forbid create; plain chat allows.
    const base = { list: async () => [] } as never;
    let created = 0;
    const fakeService = { createTask: async () => { created++; return 't1'; }, getTask: async (id: string) => ({ id, cron: '* * * * *', prompt: 'p', createdAt: 1 }) };
    const ctxBase = { sessionId: 's1', generationId: 'g1', accountId: ACCOUNT_A, workspace: '/ws' };
    const cronService = createSessionBoundCronService({ ...ctxBase, allowCreate: false }, base, fakeService as never);
    await assert.rejects(() => cronService.create({ cron: '* * * * *', prompt: 'again' }), /cannot create recursive Cron/);
    const chatService = createSessionBoundCronService({ ...ctxBase, allowCreate: true }, base, fakeService as never);
    await chatService.create({ cron: '* * * * *', prompt: 'normal' });
    assert.equal(created, 1);

    // Route maps cronRun=true (legacy) to cronOrigin too, which agent-client turns into allowCreate=false.
    const routeSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app/api/chat/route.ts'), 'utf8');
    const clientSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/agent-client.ts'), 'utf8');
    assert.match(routeSrc, /body\.cronRun === true \? \{ cronOrigin:/);
    assert.match(clientSrc, /allowCreate: !options\.cronOrigin/);

    // Electron main syncs auth changes to the trusted endpoint with internal token.
    const mainSrc = fs.readFileSync(path.resolve(process.cwd(), 'electron/main.ts'), 'utf8');
    assert.match(mainSrc, /syncTrustedAccountToServer\(nextState\)/);
    assert.match(mainSrc, /path: '\/api\/auth\/current-account'/);
    assert.match(mainSrc, /Bearer \$\{cronShutdownToken\}/);
  });

  it('6. scheduler auto-clears recovered owner pause before scan without depending on another task wake', async () => {
    useDb();
    const session = makeSession();
    const taskId = seedOwnerTask(session.id, { cron: '* * * * *', createdAt: Date.now() - 10 * 60_000 });
    updateSessionStatus(session.id, 'archived');
    const controller = makeController(async () => ({ output: 'ok' }));
    await controller.pump();
    const pausedRow = getDb().prepare('SELECT owner_pause_reason FROM cron_tasks WHERE id = ?').get(taskId) as { owner_pause_reason: string | null };
    assert.match(pausedRow.owner_pause_reason ?? '', /^OWNER_SESSION_ARCHIVED/);

    const storage = new SqliteCronStorage();
    let dueCount = 0;
    const scheduler = new CronScheduler({
      storage,
      refreshTasks: (tasks) => {
        const reasons = controller.refreshTaskPauseReasons();
        return tasks.map((task) => ({ ...task, ownerPauseReason: reasons.get(task.id) ?? null } as CronTask));
      },
      onDue: async (task, fireTime) => {
        dueCount++;
        controller.recordDue(task.id, fireTime);
      },
    });
    cleanups.push(() => scheduler.stop());
    await scheduler.start();
    assert.equal(dueCount, 0);

    updateSessionStatus(session.id, 'active');
    await scheduler.wake(taskId);
    await scheduler.wake(taskId);
    await scheduler.wake(taskId);
    assert.equal(dueCount, 1, 'due callback fires once after repeated wakes');
    const after = getDb().prepare('SELECT owner_pause_reason FROM cron_tasks WHERE id = ?').get(taskId) as { owner_pause_reason: string | null };
    assert.equal(after.owner_pause_reason, null);
  });

  it('6b. wakeOwnerCronTasks production hook wakes the registered CronRuntime owner pump, and stop unregisters it', async () => {
    useDb();
    const session = makeSession();
    const taskId = seedOwnerTask(session.id);
    let runs = 0;
    const runtime = new CronRuntime({
      ownerExecutor: async () => { runs++; return { output: 'woken' }; },
      isOwnerSessionBusy: () => false,
    });
    cleanups.push(() => runtime.stop({ drainMs: 50 }));
    await runtime.start();
    const controller = runtime.getOwnerController()!;
    const rec = controller.recordDue(taskId, 60_000)!;
    await controller.pump();
    await waitFor(() => runs === 1);
    await controller.waitForExecution(rec.executionId, 1_000);
    // A second due window is flushed by the lightweight wake hook (no static cron-runtime import needed).
    const rec2 = controller.recordDue(taskId, 70_000)!;
    wakeOwnerCronTasks();
    await waitFor(() => runs === 2);
    await controller.waitForExecution(rec2.executionId, 1_000);

    await runtime.stop({ drainMs: 50 });
    const rec3 = controller.recordDue(taskId, 80_000)!;
    wakeOwnerCronTasks();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(runs, 2);
    assert.equal(controller.getExecution(rec3.executionId)?.status, 'pending');
  });

  it('6c. CronRuntime.stop removes only its own registered wake handler', async () => {
    useDb();
    const runtime = new CronRuntime({ isOwnerSessionBusy: () => false });
    cleanups.push(() => runtime.stop({ drainMs: 50 }));
    await runtime.start();
    let replacementCalls = 0;
    const replacement = () => { replacementCalls++; };
    try {
      registerOwnerCronWakeHandler(replacement);
      await runtime.stop({ drainMs: 50 });
      wakeOwnerCronTasks();
      assert.equal(replacementCalls, 1);
    } finally {
      registerOwnerCronWakeHandler(null);
    }
  });

  it('7. CronTaskCard pause reason codes map to bilingual i18n strings without raw English details', () => {
    const reasons = [
      'OWNER_SESSION_ARCHIVED: Bound chat session is archived',
      'OWNER_SESSION_DELETED: Bound chat session is deleted',
      'OWNER_ACCOUNT_MISMATCH: Signed-in account changed after task creation',
      'OWNER_ACCOUNT_UNAVAILABLE: Signed-in account is not ready',
      'OWNER_WORKSPACE_MISMATCH: Session workspace changed',
      'OWNER_SOMETHING_ELSE: raw english detail',
    ];
    for (const reason of reasons) {
      const key = getOwnerPauseReasonTranslationKey(reason);
      const enText = en[key as keyof typeof en] as string;
      const zhText = zh[key as keyof typeof zh] as string;
      assert.ok(enText && zhText);
      assert.doesNotMatch(zhText, /Bound chat session|Signed-in account|Session workspace|raw english detail/);
      assert.match(zhText, /[\u4e00-\u9fff]/);
      assert.doesNotMatch(enText, /[\u4e00-\u9fff]/);
    }
  });

  it('8. tool approval timeout stops run and late approval never dispatches, preserving pending/timeout record; run timeout also blocks late approval', async (t) => {
    useDb();
    const session = makeSession();
    const highRiskInput = { command: 'rm -rf /tmp/cron-review-critical' };

    // (a) Existing 30-minute approval timeout path via canUseTool handler.
    const ac1 = new AbortController();
    const events: PermissionRequestEvent[] = [];
    const handler1 = createCanUseToolHandler({
      sessionId: session.id,
      workingDir: '/tmp',
      getPermissionProfile: () => 'default',
      abortSignal: ac1.signal,
      emitPermissionRequest: (e) => events.push(e),
    });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const toolCall1 = handler1({ name: 'Bash' }, highRiskInput);
    t.mock.timers.tick(1);
    const permId = events[0]?.permissionRequestId;
    assert.ok(permId, 'permission_request event emitted for visible pending approval');
    const pendingRow = getPermissionRequest(permId!);
    assert.equal(pendingRow?.status, 'pending');
    assert.ok(pendingRow?.tool_input.includes('rm -rf'));

    t.mock.timers.tick(30 * 60 * 1000);
    const result1 = await toolCall1;
    t.mock.timers.reset();
    assert.equal(result1.behavior, 'deny');
    assert.equal(getPermissionRequest(permId!)?.status, 'timeout');
    // Model loop stops after denial (no tool outbound execution); simulate run abort after timeout.
    ac1.abort();
    assert.notEqual(result1.behavior, 'allow');
    let outboundDispatches = 0;
    if ((result1 as { behavior: string }).behavior === 'allow') outboundDispatches++;
    assert.equal(resolvePendingPermission(permId!, { behavior: 'allow', updatedInput: highRiskInput }), false);
    assert.equal(outboundDispatches, 0);
    const lateRow = getPermissionRequest(permId!)!;
    assert.equal(lateRow.status, 'timeout');
    assert.equal(lateRow.updated_input, null);

    // (b) Cron run timeout while tool permission is pending: actual run times out, late approval rejected.
    const session2 = makeSession('Owner 2', '/tmp/cron-owner-2');
    const taskId = seedOwnerTask(session2.id);
    let permId2 = '';
    let dispatch2 = 0;
    const controller = makeController(async (ctx) => {
      const ac = new AbortController();
      ctx.signal.addEventListener('abort', () => ac.abort(), { once: true });
      const handler = createCanUseToolHandler({
        sessionId: session2.id,
        workingDir: '/tmp',
        getPermissionProfile: () => 'default',
        abortSignal: ac.signal,
        emitPermissionRequest: (e) => { permId2 = e.permissionRequestId; },
      });
      const outcome = await handler({ name: 'Bash' }, highRiskInput);
      if (outcome.behavior === 'allow') dispatch2++;
      return { output: 'tool denied' };
    }, { timeoutMs: 80 });

    controller.recordDue(taskId, 40_000);
    await controller.pump();
    await waitFor(() => permId2 !== '');
    assert.equal(getPermissionRequest(permId2)?.status, 'pending');
    const execRow = getDb().prepare('SELECT id FROM cron_executions WHERE cron_task_id = ?').get(taskId) as { id: string };
    const terminal = await controller.waitForExecution(execRow.id, 2_000);
    assert.equal(terminal?.status, 'timeout');
    await waitFor(() => getPermissionRequest(permId2)?.status === 'aborted');
    assert.equal(resolvePendingPermission(permId2, { behavior: 'allow' }), false);
    assert.equal(dispatch2, 0);
    assert.equal(getPermissionRequest(permId2)?.status, 'aborted');

    // Direct resolvePermissionRequest also never overwrites non-pending rows.
    assert.equal(resolvePermissionRequest(permId2, 'allow'), false);
  });
});
