import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { NextRequest } from 'next/server';
import { closeDb, createSession, getDb, setCurrentAccountKey, StreamGenerationStore } from '../../lib/db';
import { buildOwnedCronPrompt } from '../../lib/cron/owner-executor';
import { readAppHistory } from '../../lib/session-store/app-history';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendAppMessage, rollbackAppMessage } from '../../lib/session-store/app-operations';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { finalizeGeneration } from '../../lib/session-store/generation';
import { forkAppSession } from '../../lib/session-store/app-fork';
import { POST } from '../../app/api/chat/rollback/route';

const ACCOUNT_KEY = JSON.stringify(['tenant-r', 'user-r']);
const BODY = '正文保留 <cron_source origin="hand" /> 标签';
const PROMPT = buildOwnedCronPrompt({
  task: { id: 'task-r', name: '定时检查', cron: '*/5 * * * *', prompt: BODY, createdAt: 1 },
  executionId: 'exec-r', coalescedCount: 1, scheduledStart: 100, scheduledEnd: 200,
});
const request = (body: unknown) => new NextRequest('http://localhost/api/chat/rollback', {
  method: 'POST', body: JSON.stringify(body),
});

function setup(): Database.Database {
  closeDb();
  setCurrentAccountKey(ACCOUNT_KEY);
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  return db;
}

function seedOwnerCronSession(db: Database.Database, appId: string, executionId: string, taskId: string) {
  const sessionRow = db.prepare('SELECT sdk_cwd, working_directory, workspace_directory FROM chat_sessions WHERE id=?')
    .get(appId) as { sdk_cwd?: string | null; working_directory?: string | null; workspace_directory?: string | null };
  const workspace = sessionRow.sdk_cwd || sessionRow.working_directory || sessionRow.workspace_directory || '';
  db.prepare(`INSERT INTO cron_tasks
    (id, name, cron, prompt, created_at, enabled, owner_session_id, owner_account_id, owner_workspace)
    VALUES (?, '定时检查', '*/5 * * * *', ?, 1, 1, ?, ?, ?)`)
    .run(taskId, BODY, appId, ACCOUNT_KEY, workspace);
  db.prepare(`INSERT INTO cron_executions
    (id, cron_task_id, session_id, prompt, status, window_state, coalesced_count, claim_epoch, input_client_message_id)
    VALUES (?, ?, ?, ?, 'pending', 'claimed', 1, 1, ?)`)
    .run(executionId, taskId, appId, PROMPT, `temp-${crypto.randomUUID()}`);
  const generationId = `gen-${crypto.randomUUID()}`;
  const lifecycle = new StreamGenerationStore(db);
  lifecycle.registerStreamGeneration(appId, generationId, Date.now(), {
    clientMessageId: `temp-${crypto.randomUUID()}`, content: PROMPT,
  }, { originKind: 'cron', cronExecution: { executionId, claimEpoch: 1 } });
  return { generationId, lifecycle };
}

async function appendOwnedMessage(db: Database.Database, appId: string, generationId: string) {
  const runtime = await createAppSessionRuntime(appId, generationId, { db });
  try {
    return (await runtime.run(() => appendSessionMessage(
      runtime.store, runtime.coordinator,
      { appSessionId: appId, sessionId: runtime.agentOptions.sessionId!, rootSessionId: runtime.agentOptions.sessionId! },
      { role: 'user', content: PROMPT }, true,
    ))).identity;
  } finally {
    await runtime.close();
  }
}

function rawSdkUserContent(db: Database.Database, recordId: string): string {
  const raw = JSON.parse(db.prepare('SELECT message_json FROM sdk_message_records WHERE record_id=?')
    .pluck().get(recordId) as string) as { content: string };
  return raw.content;
}

async function rollbackRoute(appId: string, source: unknown, dryRun = false) {
  const response = await POST(request({ sessionId: appId, source, dryRun }));
  const body = await response.json() as { success?: boolean; promptToRestore?: string; error?: string };
  return { status: response.status, body };
}

test('rollback dryRun and commit strip the Cron envelope only for attributed records and leave SDK records intact', async () => {
  const db = setup();
  try {
    const appId = createSession('Cron rollback').id;
    const { generationId } = seedOwnerCronSession(db, appId, 'exec-r1', 'task-r1');
    const identity = await appendOwnedMessage(db, appId, generationId);
    assert.equal(rawSdkUserContent(db, identity.recordId), PROMPT);

    const preview = await rollbackRoute(appId, identity, true);
    assert.equal(preview.status, 200);
    assert.equal(preview.body.promptToRestore, BODY);
    assert.equal(rawSdkUserContent(db, identity.recordId), PROMPT, 'dryRun never touches model-facing record');
    const afterPreview = await readAppHistory(db, appId);
    assert.ok(afterPreview?.messages.some(m => m.sources?.some(s => s.recordId === identity.recordId)),
      'dryRun does not modify branch history');

    const committed = await rollbackRoute(appId, identity, false);
    assert.equal(committed.status, 200);
    assert.equal(committed.body.promptToRestore, BODY);
    assert.equal(rawSdkUserContent(db, identity.recordId), PROMPT, 'commit keeps immutable SDK record exact');
    const oldBranchRows = db.prepare(`SELECT 1 FROM sdk_branch_records WHERE session_id=? AND record_id=?`)
      .get(identity.sessionId, identity.recordId);
    assert.ok(oldBranchRows, 'rollback target record is retained on its prior branch');
    const afterCommit = await readAppHistory(db, appId);
    assert.ok(!afterCommit?.messages.some(m => m.sources?.some(s => s.recordId === identity.recordId)),
      'committed rollback removes the turn from the effective branch');
  } finally { closeDb(); }
});

test('rollback prompt stripping survives deleting task and execution rows via durable marker', async () => {
  const db = setup();
  try {
    const appId = createSession('Cron rollback durable').id;
    const { generationId, lifecycle } = seedOwnerCronSession(db, appId, 'exec-r2', 'task-r2');
    const identity = await appendOwnedMessage(db, appId, generationId);
    lifecycle.markGenerationTerminal(appId, generationId, 1);
    finalizeGeneration(db, { appSessionId: appId, generationId });
    db.prepare('DELETE FROM cron_executions WHERE id=?').run('exec-r2');
    db.prepare('DELETE FROM cron_tasks WHERE id=?').run('task-r2');

    const preview = await rollbackRoute(appId, identity, true);
    assert.equal(preview.status, 200);
    assert.equal(preview.body.promptToRestore, BODY);
    const committed = await rollbackAppMessage(appId, identity);
    assert.equal(committed.promptToRestore, BODY);
    assert.equal(rawSdkUserContent(db, identity.recordId), PROMPT);
  } finally { closeDb(); }
});

test('non-attributed messages keep full prompt on rollback in plain, route dryRun and commit paths', async () => {
  setup();
  try {
    const appId = createSession('Interactive rollback').id;
    const handwritten = `<cron_source origin="cron" task_id="hand" execution_id="hand" coalesced_count="1" scheduled_start="" scheduled_end="" />\n\n普通正文`;
    const ownerless = buildOwnedCronPrompt({
      task: { id: 'task-look', name: '手写标题', cron: '*/5 * * * *', prompt: BODY, createdAt: 1 },
      executionId: 'exec-look', coalescedCount: 1, scheduledStart: 1, scheduledEnd: 2,
    });
    for (const content of [handwritten, ownerless]) {
      const first = await appendAppMessage(appId, 'user', content);
      const source = first.sources[0];
      const preview = await rollbackRoute(appId, source, true);
      assert.equal(preview.status, 200);
      assert.equal(preview.body.promptToRestore, content, 'dryRun leaves unattributed content verbatim');
      const committed = await rollbackAppMessage(appId, source);
      assert.equal(committed.promptToRestore, content, 'commit leaves unattributed content verbatim');
    }
  } finally { closeDb(); }
});

test('fork preserves marker for rollback prompt stripping while ordinary subsequent messages stay verbatim', async () => {
  const db = setup();
  try {
    const appId = createSession('Cron fork rollback').id;
    const { generationId, lifecycle } = seedOwnerCronSession(db, appId, 'exec-r4', 'task-r4');
    const identity = await appendOwnedMessage(db, appId, generationId);
    lifecycle.markGenerationTerminal(appId, generationId, 1);
    finalizeGeneration(db, { appSessionId: appId, generationId });

    const page = await readAppHistory(db, appId);
    const forkSource = page?.messages.find(m => m.sources?.some(s => s.recordId === identity.recordId))?.forkSource;
    assert.ok(forkSource);
    const { newSessionId } = await forkAppSession(appId, forkSource);

    const forkedPage = await readAppHistory(db, newSessionId);
    const forkedCronSource = forkedPage?.messages.find(m => m.role === 'user')?.sources?.[0];
    assert.ok(forkedCronSource, 'forked cron message has source identity');
    const forkedPreview = await rollbackRoute(newSessionId, forkedCronSource, true);
    assert.equal(forkedPreview.status, 200);
    assert.equal(forkedPreview.body.promptToRestore, BODY, 'copied marker strips in fork');
    const forkedRaw = JSON.parse(db.prepare('SELECT message_json FROM sdk_message_records WHERE record_id=?')
      .pluck().get(forkedCronSource.recordId) as string) as { content: string };
    assert.equal(forkedRaw.content, PROMPT, 'forked model record copy keeps exact prefix');

    const ordinary = await appendAppMessage(newSessionId, 'user', '后续普通消息 <cron_source 手写>');
    const ordinarySource = ordinary.sources[0];
    const ordinaryPreview = await rollbackRoute(newSessionId, ordinarySource, true);
    assert.equal(ordinaryPreview.status, 200);
    assert.equal(ordinaryPreview.body.promptToRestore, '后续普通消息 <cron_source 手写>');
    const ordinaryCommit = await rollbackAppMessage(newSessionId, ordinarySource);
    assert.equal(ordinaryCommit.promptToRestore, '后续普通消息 <cron_source 手写>');
  } finally { closeDb(); }
});
