import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { NextRequest } from 'next/server';
import { closeDb, createSession, getDb, setCurrentAccountKey, StreamGenerationStore } from '../../lib/db';
import { buildOwnedCronPrompt } from '../../lib/cron/owner-executor';
import { stripCronSourcePrefixText, readCronOwnedGenerationIds, readCronOwnedRecordIds } from '../../lib/cron/source-tag-display';
import { readAppHistory } from '../../lib/session-store/app-history';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { finalizeGeneration } from '../../lib/session-store/generation';
import { forkAppSession } from '../../lib/session-store/app-fork';
import { GET as messagesGET } from '../../app/api/chat/sessions/[id]/messages/route';

const ACCOUNT_KEY = JSON.stringify(['tenant-a', 'user-a']);
const BODY = '第一行正文\n第二行正文';
const PROMPT = buildOwnedCronPrompt({
  task: { id: 'task-d', name: '定时检查', cron: '*/5 * * * *', prompt: BODY, createdAt: 1 },
  executionId: 'exec-d', coalescedCount: 1, scheduledStart: 100, scheduledEnd: 200,
});

function setup(): Database.Database {
  closeDb();
  setCurrentAccountKey(ACCOUNT_KEY);
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  return db;
}

function insertOwnerTaskAndExecution(db: Database.Database, appId: string, taskId: string, executionId: string, prompt = BODY, name: string | null = '定时检查') {
  const sessionRow = db.prepare('SELECT sdk_cwd, working_directory, workspace_directory FROM chat_sessions WHERE id=?')
    .get(appId) as { sdk_cwd?: string | null; working_directory?: string | null; workspace_directory?: string | null };
  const workspace = sessionRow.sdk_cwd || sessionRow.working_directory || sessionRow.workspace_directory || '';
  db.prepare(`INSERT INTO cron_tasks
    (id, name, cron, prompt, created_at, enabled, owner_session_id, owner_account_id, owner_workspace)
    VALUES (?, ?, '*/5 * * * *', ?, 1, 1, ?, ?, ?)`)
    .run(taskId, name, prompt, appId, ACCOUNT_KEY, workspace);
  db.prepare(`INSERT INTO cron_executions
    (id, cron_task_id, session_id, prompt, status, window_state, coalesced_count, claim_epoch, input_client_message_id)
    VALUES (?, ?, ?, ?, 'pending', 'claimed', 1, 1, ?)`)
    .run(executionId, taskId, appId, prompt, `temp-${crypto.randomUUID()}`);
}

function userTextForRecord(page: Awaited<ReturnType<typeof readAppHistory>>, recordId: string): string | undefined {
  const message = page?.messages.find(item => item.sources?.some(source => source.recordId === recordId));
  if (typeof message?.content !== 'string') return undefined;
  try {
    const parsed = JSON.parse(message.content) as Array<{ type?: string; text?: string }>;
    if (Array.isArray(parsed)) return parsed.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n');
  } catch { /* plain string content */ }
  return message.content;
}

test('batch queries prepare placeholders per chunk (400, 401, 801 with last-chunk hit) and GET limit=1 returns 200', async () => {
  const db = setup();
  const appId = createSession('Batch history').id;
  const taskId = 'task-batch';
  const execId = 'exec-batch';
  insertOwnerTaskAndExecution(db, appId, taskId, execId);
  const generationId = 'gen-batch-real';
  const lifecycle = new StreamGenerationStore(db);
  lifecycle.registerStreamGeneration(appId, generationId, Date.now(), {
    clientMessageId: `temp-${crypto.randomUUID()}`, content: PROMPT,
  }, {
    originKind: 'cron',
    cronExecution: { executionId: execId, claimEpoch: 1 },
  });
  const runtime = await createAppSessionRuntime(appId, generationId, { db });
  let recordId = '';
  try {
    const { identity } = await runtime.run(() => appendSessionMessage(
      runtime.store, runtime.coordinator,
      { appSessionId: appId, sessionId: runtime.agentOptions.sessionId!, rootSessionId: runtime.agentOptions.sessionId! },
      { role: 'user', content: PROMPT }, true,
    ));
    recordId = identity.recordId;
  } finally { await runtime.close(); }

  for (const size of [400, 401, 801]) {
    const generationIds = [...Array.from({ length: size - 1 }, (_, i) => `missing-gen-${i}`), generationId];
    const ownedGens = readCronOwnedGenerationIds(db, appId, generationIds);
    assert.equal(ownedGens.size, 1, `generation batch size ${size} hits in last chunk`);
    assert.ok(ownedGens.has(generationId));

    const recordIds = [...Array.from({ length: size - 1 }, (_, i) => `missing-record-${i}`), recordId];
    const ownedRecords = readCronOwnedRecordIds(db, appId, runtimeSessionId(db, appId), recordIds);
    assert.equal(ownedRecords.size, 1, `record batch size ${size} hits in last chunk`);
    assert.ok(ownedRecords.has(recordId));
  }

  // 401 recovered-input rows force readCronOwnedGenerationIds past the 400 batch boundary.
  const insertGen = db.prepare(`INSERT INTO stream_generations
    (session_id, generation_id, state, started_at, interrupted_at, origin_kind) VALUES (?, ?, 'running', ?, ?, 'cron')`);
  const insertRecovery = db.prepare(`INSERT INTO session_input_recovery
    (app_session_id, generation_id, client_message_id, content, has_attachments) VALUES (?, ?, ?, ?, 0)`);
  db.transaction(() => {
    for (let i = 0; i < 400; i++) {
      const gid = `gen-rec-${i}`;
      insertGen.run(appId, gid, 1000 + i, 2000 + i);
      insertRecovery.run(appId, gid, `temp-rec-${i}`, `ordinary-${i}`);
    }
    // Last row is a separate recovered Cron input owned by origin_kind + execution binding.
    insertGen.run(appId, 'gen-batch-recovered', 5000, 6000);
    db.prepare('UPDATE cron_executions SET generation_id=? WHERE id=?').run('gen-batch-recovered', execId);
    insertRecovery.run(appId, 'gen-batch-recovered', `temp-${crypto.randomUUID()}`, PROMPT);
  })();

  const response = await messagesGET(
    new NextRequest(`http://localhost/api/chat/sessions/${appId}/messages?limit=1`),
    { params: Promise.resolve({ id: appId }) },
  );
  assert.equal(response.status, 200);
  const body = await response.json() as { messages: Array<{ content?: string }> };
  assert.ok(Array.isArray(body.messages));
});

function runtimeSessionId(db: Database.Database, appId: string): string {
  return db.prepare('SELECT sdk_session_id FROM chat_sessions WHERE id=?').pluck().get(appId) as string;
}

test('unnamed task header may span multiple lines and strips only the system block', () => {
  const prompt = '第一行\n第二行\n第三行：检查项目进度并汇报详细情况，不要遗漏';
  const built = buildOwnedCronPrompt({
    task: { id: 'task-unnamed', cron: '*/5 * * * *', prompt, createdAt: 1 },
    executionId: 'exec-unnamed', coalescedCount: 2, scheduledStart: 10, scheduledEnd: 20,
  });
  assert.ok(built.split('\n').length > 5, 'header title itself contains newlines');
  assert.equal(stripCronSourcePrefixText(built), prompt);

  const withBracket = '甲]\n乙]\n<cron_source 手写>';
  const builtBracket = buildOwnedCronPrompt({
    task: { id: 'task-b', cron: '*/5 * * * *', prompt: withBracket, createdAt: 1 },
    executionId: 'exec-b', coalescedCount: 1, scheduledStart: null, scheduledEnd: null,
  });
  assert.equal(stripCronSourcePrefixText(builtBracket), withBracket);
});

test('durable attribution strips while running before runtime.close, after finalize, after task deletion + reopen', async () => {
  let db = setup();
  const appId = createSession('Durable cron').id;
  insertOwnerTaskAndExecution(db, appId, 'task-dur', 'exec-dur');
  const generationId = 'gen-dur';
  const lifecycle = new StreamGenerationStore(db);
  lifecycle.registerStreamGeneration(appId, generationId, Date.now(), {
    clientMessageId: `temp-${crypto.randomUUID()}`, content: PROMPT,
  }, { originKind: 'cron', cronExecution: { executionId: 'exec-dur', claimEpoch: 1 } });

  const runtime = await createAppSessionRuntime(appId, generationId, { db });
  let recordId = '';
  try {
    const { identity } = await runtime.run(() => appendSessionMessage(
      runtime.store, runtime.coordinator,
      { appSessionId: appId, sessionId: runtime.agentOptions.sessionId!, rootSessionId: runtime.agentOptions.sessionId! },
      { role: 'user', content: PROMPT }, true,
    ));
    recordId = identity.recordId;
    const whileRunning = await readAppHistory(db, appId);
    assert.equal(userTextForRecord(whileRunning, recordId), BODY, 'stripped immediately after appendSessionMessage before runtime.close');
  } finally {
    await runtime.close();
  }

  lifecycle.markGenerationTerminal(appId, generationId, 1);
  finalizeGeneration(db, { appSessionId: appId, generationId });
  assert.equal(userTextForRecord(await readAppHistory(db, appId), recordId), BODY, 'still stripped after finalizeGeneration');

  db.prepare('DELETE FROM cron_executions WHERE id=?').run('exec-dur');
  db.prepare('DELETE FROM cron_tasks WHERE id=?').run('task-dur');
  closeDb();
  db = getDb();
  assert.equal(userTextForRecord(await readAppHistory(db, appId), recordId), BODY,
    'reopen after deleting task and execution rows still strips via durable record marker');

  const raw = JSON.parse(db.prepare('SELECT message_json FROM sdk_message_records WHERE record_id=?')
    .pluck().get(recordId) as string) as { content: string };
  assert.equal(raw.content, PROMPT, 'model-facing immutable record still carries the exact system prefix');
});

test('fork keeps stripping even after source task/execution rows were deleted; model copy unchanged', async () => {
  const db = setup();
  const appId = createSession('Fork source').id;
  insertOwnerTaskAndExecution(db, appId, 'task-fork', 'exec-fork');
  const generationId = 'gen-fork';
  const lifecycle = new StreamGenerationStore(db);
  lifecycle.registerStreamGeneration(appId, generationId, Date.now(), {
    clientMessageId: `temp-${crypto.randomUUID()}`, content: PROMPT,
  }, { originKind: 'cron', cronExecution: { executionId: 'exec-fork', claimEpoch: 1 } });
  const runtime = await createAppSessionRuntime(appId, generationId, { db });
  let identity!: { recordId: string; messageId: string; branchId: string; sessionId: string };
  try {
    identity = (await runtime.run(() => appendSessionMessage(
      runtime.store, runtime.coordinator,
      { appSessionId: appId, sessionId: runtime.agentOptions.sessionId!, rootSessionId: runtime.agentOptions.sessionId! },
      { role: 'user', content: PROMPT }, true,
    ))).identity;
  } finally { await runtime.close(); }
  lifecycle.markGenerationTerminal(appId, generationId, 1);
  finalizeGeneration(db, { appSessionId: appId, generationId });

  const page = await readAppHistory(db, appId);
  const forkSource = page?.messages.find(m => m.sources?.some(s => s.recordId === identity.recordId))?.forkSource;
  assert.ok(forkSource);

  db.prepare('DELETE FROM cron_executions WHERE id=?').run('exec-fork');
  db.prepare('DELETE FROM cron_tasks WHERE id=?').run('task-fork');

  const { newSessionId } = await forkAppSession(appId, forkSource);
  const forkedPage = await readAppHistory(db, newSessionId);
  const forkedUser = forkedPage?.messages.find(m => m.role === 'user');
  assert.ok(forkedUser);
  const text = typeof forkedUser.content === 'string' && forkedUser.content.startsWith('[')
    ? (JSON.parse(forkedUser.content) as Array<{ text?: string }>).map(b => b.text ?? '').join('\n')
    : forkedUser.content;
  assert.equal(text, BODY, 'forked session strips via copied record marker without cron task rows');
});

test('ordinary recovery inputs, interactive prompts and handwritten <cron_source> are never stripped', async () => {
  const db = setup();
  const appId = createSession('Ordinary input').id;
  const handwritten = `<cron_source origin="cron" task_id="hand" execution_id="hand" coalesced_count="1" scheduled_start="" scheduled_end="" />\n\n用户正文`;
  const lookalike = buildOwnedCronPrompt({
    task: { id: 'task-look', name: '手写标题', cron: '*/5 * * * *', prompt: BODY, createdAt: 1 },
    executionId: 'exec-look', coalescedCount: 1, scheduledStart: 1, scheduledEnd: 2,
  });
  const lifecycle = new StreamGenerationStore(db);
  const gidInteractive = 'gen-ordinary-interactive';
  lifecycle.registerStreamGeneration(appId, gidInteractive, Date.now(), {
    clientMessageId: `temp-${crypto.randomUUID()}`, content: handwritten,
  }, { originKind: 'interactive' });
  lifecycle.interruptUncommittedInput(appId, gidInteractive);

  const runtime = await createAppSessionRuntime(appId, 'gen-ordinary-record', { db });
  let recordId = '';
  try {
    recordId = (await runtime.run(() => appendSessionMessage(
      runtime.store, runtime.coordinator,
      { appSessionId: appId, sessionId: runtime.agentOptions.sessionId!, rootSessionId: runtime.agentOptions.sessionId! },
      { role: 'user', content: lookalike }, true,
    ))).identity.recordId;
  } finally { await runtime.close(); }

  const page = await readAppHistory(db, appId, { includeRecoveredInputs: true });
  const recovered = page?.messages.find(m => m._recoveredInput);
  assert.equal(recovered?.content, handwritten, 'ordinary recovered input untouched even when containing cron tag');
  assert.equal(userTextForRecord(page, recordId), lookalike, 'interactive message with system-like header keeps full text');
});
