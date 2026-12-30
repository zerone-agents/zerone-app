import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  closeDb,
  createSession,
  getDb,
  reconcileCronExecutionOutcome,
  setCurrentAccountKey,
} from '@/lib/db';
import { StreamGenerationStore } from '@/lib/db/stream-generations';
import { OwnerCronController } from '@/lib/cron/owner-cron-controller';
import { CronRuntime } from '@/lib/cron/cron-runtime';
import { currentOwnerAccountId, effectiveSessionWorkspace } from '@/lib/cron/owner-context';
import { getStreamRegistry } from '@/lib/stream-registry';
import { verifyGenerationDrainProof } from '@/lib/shutdown-proof';
import type { AgentRuntimeEvent } from '@/types';

let dataDir: string | undefined;
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop()!;
    try { await fn(); } catch { /* ignore cleanup */ }
  }
  getStreamRegistry().dispose();
  closeDb();
  if (dataDir) {
    fs.rmSync(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
});

function useDb(): void {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-cron-handoff-'));
  process.env.ZERONE_DATA_DIR = dataDir;
  getDb();
  setCurrentAccountKey(JSON.stringify(['tenant-a', 'user-a']));
}

function seedSessionAndTask(cron = '*/5 * * * *', prompt = '检查 CI 状态') {
  const s = createSession('Bound chat', 'claude-sonnet-4-5', undefined, '/tmp/owner-ws');
  getDb().prepare("UPDATE chat_sessions SET title = '保持原标题', permission_profile = 'default' WHERE id = ?").run(s.id);
  const row = getDb().prepare('SELECT sdk_cwd, working_directory, workspace_directory FROM chat_sessions WHERE id = ?').get(s.id) as
    { sdk_cwd?: string; working_directory?: string; workspace_directory?: string };
  const workspace = effectiveSessionWorkspace(row);
  const taskId = crypto.randomUUID();
  getDb().prepare(`INSERT INTO cron_tasks (id, name, cron, prompt, created_at, enabled, owner_session_id, owner_account_id, owner_workspace, one_shot)
    VALUES (?, 'CI 检查', ?, ?, ?, 1, ?, ?, ?, 0)`)
    .run(taskId, cron, prompt, Date.now(), s.id, currentOwnerAccountId(), workspace);
  return { sessionId: s.id, taskId, workspace };
}

async function waitUntil(pred: () => boolean, timeoutMs = 3000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.fail('condition not met before timeout');
}

describe('Default owner handoff into the real chat session', () => {
  it('delivers with explicit Cron source tag and coalesced label via /api/chat, confirms watermark only after handoff, and stores output', async () => {
    useDb();
    const { sessionId, taskId } = seedSessionAndTask();
    const sessionBefore = getDb().prepare('SELECT model, title, permission_profile, sdk_cwd, hidden, status FROM chat_sessions WHERE id = ?').get(sessionId);
    const sessionCountBefore = (getDb().prepare('SELECT COUNT(*) FROM chat_sessions').pluck().get() as number);

    let capturedBody: Record<string, unknown> | undefined;
    let streamCtl: ReadableStreamDefaultController<AgentRuntimeEvent> | undefined;
    const generationId = 'gen-owner-default-1';
    const registry = getStreamRegistry();

    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      capturedBody = body;
      // Before HTTP acknowledgement/handoff confirmation, nothing is marked covered or running.
      const pre = getDb().prepare('SELECT status, handoff_confirmed_at FROM cron_executions WHERE id = ?')
        .get((body.cronExecution as { executionId: string }).executionId) as { status: string; handoff_confirmed_at: number | null };
      assert.equal(pre.status, 'pending');
      assert.equal(pre.handoff_confirmed_at, null);

      registry.register(sessionId, () => new ReadableStream<AgentRuntimeEvent>({
        start(c) {
          streamCtl = c; // closed explicitly after handoff assertions
        },
      }), { sdkSessionId: '', generationId });

      return new Response(JSON.stringify({ sessionId, started: true, generationId }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const controller = new OwnerCronController({ fetchImpl, isSessionBusy: () => false });
    cleanups.push(() => controller.stop(100));
    const rec = controller.recordDue(taskId, 10_000)!;
    controller.recordDue(taskId, 20_000); // coalesced_count = 2
    await controller.pump();

    await waitUntil(() => controller.getExecution(rec.executionId)?.status === 'running');
    assert.ok(streamCtl);
    assert.ok(capturedBody);
    assert.equal(capturedBody.session_id, sessionId);
    assert.equal('model' in capturedBody, false, 'Cron handoff must not override session model');
    assert.equal('permission_profile' in capturedBody, false, 'Cron handoff must not override permissions');
    const cronMeta = capturedBody.cronExecution as { executionId: string; taskId: string; claimEpoch: number };
    assert.equal(cronMeta.executionId, rec.executionId);
    assert.equal(cronMeta.taskId, taskId);
    assert.equal(cronMeta.claimEpoch, 2); // first insert=1, pump claim bumps to 2
    assert.match(String(capturedBody.content), /Cron/);
    assert.match(String(capturedBody.content), /合并 2 次/);
    assert.match(String(capturedBody.content), new RegExp(taskId));
    assert.match(String(capturedBody.content), new RegExp(rec.executionId));

    // Watermark confirmed at handoff while run is still streaming.
    const taskAfterHandoff = getDb().prepare('SELECT last_confirmed_fire_at FROM cron_tasks WHERE id = ?').get(taskId) as { last_confirmed_fire_at: number };
    assert.equal(taskAfterHandoff.last_confirmed_fire_at, 20_000);

    streamCtl!.enqueue({ type: 'text', data: 'CI 全部通过' });
    streamCtl!.close();
    await controller.waitForExecution(rec.executionId);
    const finalRow = controller.getExecution(rec.executionId)!;
    assert.equal(finalRow.status, 'succeeded');
    assert.equal(finalRow.session_id, sessionId);
    assert.match(finalRow.output ?? '', /CI 全部通过/);
    assert.equal(finalRow.generation_id, generationId);
    assert.ok(finalRow.message_receipt);

    // Original session identity untouched and no hidden session created.
    assert.deepEqual(getDb().prepare('SELECT model, title, permission_profile, sdk_cwd, hidden, status FROM chat_sessions WHERE id = ?').get(sessionId), sessionBefore);
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM chat_sessions').pluck().get(), sessionCountBefore);
  });

  it('CronRuntime scheduled onDue routes owner-bound tasks into windows, never the legacy headless executor', async () => {
    useDb();
    const { sessionId, taskId } = seedSessionAndTask('* * * * *');
    // Make task's creation time old enough that prepareLatestMissedTriggers finds a due minute.
    getDb().prepare('UPDATE cron_tasks SET created_at = ? WHERE id = ?').run(Date.now() - 120_000, taskId);
    let legacyCalls = 0;
    const runtime = new CronRuntime({
      executor: async () => { legacyCalls++; return { output: 'legacy' }; },
      ownerExecutor: async () => ({ output: 'should not run while session busy' }),
      isOwnerSessionBusy: () => true,
    });
    cleanups.push(() => runtime.stop({ drainMs: 100 }));
    await runtime.start();

    const rows = getDb().prepare('SELECT * FROM cron_executions WHERE cron_task_id = ?').all(taskId) as Array<{ window_state: string; session_id: string; scheduled_fire_time: number }>;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].window_state, 'open');
    assert.equal(rows[0].session_id, sessionId);
    assert.equal(legacyCalls, 0);
  });
});

describe('Restart handoff recovery and auto-resume exclusion', () => {
  it('re-queues provably unregistered pre-handoff windows under the SAME execution id without duplicating count', async () => {
    useDb();
    const { taskId } = seedSessionAndTask();
    const first = new OwnerCronController({ ownerExecutor: async () => ({ output: 'not used' }), isSessionBusy: () => true });
    cleanups.push(() => first.stop(50));
    const rec = first.recordDue(taskId, 1_000)!;
    first.recordDue(taskId, 2_000); // count=2 in open window
    // Simulate crash after claim committed, before route registration/handoff.
    getDb().prepare("UPDATE cron_executions SET window_state = 'claimed', status = 'pending', claim_epoch = claim_epoch + 1 WHERE id = ?").run(rec.executionId);

    const seen: string[] = [];
    const restarted = new OwnerCronController({
      ownerExecutor: async (ctx) => {
        seen.push(ctx.executionId);
        ctx.confirmHandoff({ generationId: 'gen-recovered-1' });
        return { output: 'recovered once' };
      },
      isSessionBusy: () => false,
    });
    cleanups.push(() => restarted.stop(50));
    const stats = await restarted.recoverOwnedWindows();
    assert.equal(stats.requeued, 1);
    await restarted.waitForExecution(rec.executionId);
    assert.deepEqual(seen, [rec.executionId], 're-dispatched under the stable execution id');
    const row = restarted.getExecution(rec.executionId)!;
    assert.equal(row.status, 'succeeded');
    assert.equal(row.coalesced_count, 2);
    assert.equal(row.window_start_at, 1_000);
    assert.equal(row.window_end_at, 2_000);
    const all = getDb().prepare('SELECT id FROM cron_executions WHERE cron_task_id = ?').all(taskId);
    assert.equal(all.length, 1, 'no duplicate execution record created');
  });

  it('never redispatches a generation that already registered (by generation or message receipt), reconciles result, and excludes Cron from auto-resume', async () => {
    useDb();
    const { sessionId, taskId } = seedSessionAndTask();
    const controller0 = new OwnerCronController({ isSessionBusy: () => true });
    cleanups.push(() => controller0.stop(50));
    const rec = controller0.recordDue(taskId, 5_000)!;
    const claimEpoch = (controller0.getExecution(rec.executionId)!.claim_epoch) + 1;
    const clientMessageId = controller0.getExecution(rec.executionId)!.input_client_message_id!;
    getDb().prepare("UPDATE cron_executions SET window_state = 'claimed', claim_epoch = ?, status = 'running', generation_id = 'gen-registered', handoff_confirmed_at = ? WHERE id = ?")
      .run(claimEpoch, Date.now(), rec.executionId);

    // Atomic route registration path binds generation_id via metadata CAS.
    const store = new StreamGenerationStore(getDb());
    store.registerStreamGeneration(sessionId, 'gen-registered', Date.now(),
      { clientMessageId, content: JSON.stringify([{ type: 'text', text: 'cron prompt' }]) },
      { originKind: 'cron', cronExecution: { executionId: rec.executionId, claimEpoch } });
    getDb().prepare("INSERT INTO session_input_receipts (app_session_id, generation_id, client_message_id, record_id, message_id) VALUES (?, ?, ?, 'rec-1', 'msg-1')")
      .run(sessionId, 'gen-registered', clientMessageId);
    assert.equal(controller0.getExecution(rec.executionId)!.generation_id, 'gen-registered');

    // Simulate restart: fresh controller with recording mock executor.
    let modelRuns = 0;
    const restarted = new OwnerCronController({
      ownerExecutor: async () => { modelRuns++; return { output: 'SHOULD NOT RUN' }; },
      isSessionBusy: () => false,
    });
    cleanups.push(() => restarted.stop(50));
    const stats = await restarted.recoverOwnedWindows();
    assert.equal(stats.requeued, 0);
    assert.equal(stats.reconciled, 1);
    assert.equal(modelRuns, 0);
    assert.equal(restarted.getExecution(rec.executionId)!.window_state, 'claimed');

    // Auto-resume / drain handoff explicitly rejects non-interactive Cron origin.
    const proof = verifyGenerationDrainProof(getDb(), sessionId, 'gen-registered', { requireLatest: false });
    assert.equal(proof.ok, false);
    assert.equal(proof.code, 'NON_INTERACTIVE_ORIGIN');

    // Generation later commits -> collector/recovery reconciles outcome without another dispatch.
    getDb().prepare("UPDATE stream_generations SET commit_token = 'commit-tok-1', business_outcome = 'completed' WHERE generation_id = ?").run('gen-registered');
    reconcileCronExecutionOutcome(rec.executionId);
    assert.equal(restarted.getExecution(rec.executionId)!.status, 'succeeded');
    assert.equal(restarted.getExecution(rec.executionId)!.window_state, 'closed');

    await restarted.recoverOwnedWindows();
    assert.equal(modelRuns, 0);
    assert.equal((getDb().prepare('SELECT COUNT(*) FROM cron_executions WHERE cron_task_id = ?').pluck().get(taskId) as number), 1);

    // Second case: generation_id lost on row, but message receipt maps to a registered generation.
    const rec2 = restarted.recordDue(taskId, 60_000)!;
    getDb().prepare("UPDATE cron_executions SET window_state = 'claimed', claim_epoch = 3, status = 'running', handoff_confirmed_at = ?, generation_id = NULL WHERE id = ?")
      .run(Date.now(), rec2.executionId);
    const clientMsg2 = restarted.getExecution(rec2.executionId)!.input_client_message_id!;
    store.registerStreamGeneration(sessionId, 'gen-via-receipt', Date.now() + 1,
      { clientMessageId: clientMsg2, content: '[]' }, { originKind: 'cron' });
    const stats2 = await restarted.recoverOwnedWindows();
    assert.equal(stats2.requeued, 0, 'receipt proves delivery -> must not requeue');
    assert.equal(restarted.getExecution(rec2.executionId)!.generation_id, 'gen-via-receipt');
    assert.equal(modelRuns, 0);
  });

  it('does NOT redispatch when handoff confirmation exists but delivery evidence is incomplete', async () => {
    useDb();
    const { taskId } = seedSessionAndTask();
    const base = new OwnerCronController({ isSessionBusy: () => true });
    cleanups.push(() => base.stop(50));
    const rec = base.recordDue(taskId, 7_000)!;
    getDb().prepare("UPDATE cron_executions SET window_state = 'claimed', claim_epoch = 2, status = 'running', handoff_confirmed_at = ?, generation_id = NULL WHERE id = ?")
      .run(Date.now(), rec.executionId);

    let calls = 0;
    const restarted = new OwnerCronController({
      ownerExecutor: async () => { calls++; return { output: 'x' }; },
      isSessionBusy: () => false,
    });
    cleanups.push(() => restarted.stop(50));
    const stats = await restarted.recoverOwnedWindows();
    assert.equal(stats.requeued, 0);
    assert.equal(stats.awaitingEvidence, 1);
    assert.equal(calls, 0);
    assert.equal(restarted.getExecution(rec.executionId)!.window_state, 'claimed');
    assert.equal(restarted.getExecution(rec.executionId)!.status, 'running');
  });
});
