import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { initDb } from '../../lib/db/migrations';
import { StreamGenerationStore } from '../../lib/db/stream-generations';
import { buildOwnedCronPrompt } from '../../lib/cron/owner-executor';
import { readAppHistory, readGenerationMessages } from '../../lib/session-store/app-history';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { finalizeGeneration } from '../../lib/session-store/generation';
import { mergeLiveMessages } from '../../lib/live-stream/reconcile-cache';
import { registerNativeFixtureSessions } from './native-session-fixture';

const BODY_TAG = '<cron_source origin="cron" task_id="author-body" execution_id="author-body" coalesced_count="1" scheduled_start="body" scheduled_end="body" />';
const TASK_PROMPT = `${BODY_TAG}\n检查正文`;
const FULL_PROMPT = buildOwnedCronPrompt({
  task: { id: 'task-1', name: '定时检查', cron: '*/5 * * * *', prompt: TASK_PROMPT, createdAt: 1 },
  executionId: 'exec-1', coalescedCount: 3, scheduledStart: 10_000, scheduledEnd: 30_000,
});

function setupDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys=ON');
  initDb(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  return db;
}

function seedSession(db: Database.Database, appId: string): void {
  db.prepare('INSERT INTO chat_sessions (id, title) VALUES (?, ?)').run(appId, appId);
  registerNativeFixtureSessions(db);
}

function seedCronExecution(db: Database.Database, appId: string, taskId: string, executionId: string): void {
  db.prepare(`INSERT INTO cron_tasks (id, name, cron, prompt, created_at, enabled, owner_session_id)
    VALUES (?, '定时检查', '*/5 * * * *', ?, 1, 1, ?)`).run(taskId, TASK_PROMPT, appId);
  db.prepare(`INSERT INTO cron_executions
    (id, cron_task_id, session_id, prompt, status, window_state, coalesced_count, claim_epoch)
    VALUES (?, ?, ?, ?, 'running', 'claimed', 3, 1)`).run(executionId, taskId, appId, TASK_PROMPT);
}

async function appendUserRecord(
  db: Database.Database, appId: string, generationId: string, content: string,
): Promise<{ recordId: string; messageId: string; branchId: string; sdkSessionId: string }> {
  const runtime = await createAppSessionRuntime(appId, generationId, { db });
  const sdkSessionId = runtime.agentOptions.sessionId!;
  try {
    const { identity } = await runtime.run(() => appendSessionMessage(
      runtime.store, runtime.coordinator,
      { appSessionId: appId, sessionId: sdkSessionId, rootSessionId: sdkSessionId },
      { role: 'user', content }, true,
    ));
    return { recordId: identity.recordId, messageId: identity.messageId, branchId: identity.branchId, sdkSessionId };
  } finally {
    await runtime.close();
  }
}

function userContentForRecord(page: Awaited<ReturnType<typeof readAppHistory>>, recordId: string): string | undefined {
  return page?.messages.find(message => message.sources?.some(source => source.recordId === recordId))?.content;
}

test('cron-owned history and generation proof strip only the system prefix and keep model input plus body tags', async () => {
  const db = setupDb();
  try {
    const appId = 'cron-display';
    seedSession(db, appId);
    seedCronExecution(db, appId, 'task-1', 'exec-1');
    const generationId = 'gen-cron';
    const lifecycle = new StreamGenerationStore(db);
    lifecycle.registerStreamGeneration(appId, generationId, 1, undefined, { originKind: 'cron' });
    db.prepare('UPDATE cron_executions SET generation_id=? WHERE id=?').run(generationId, 'exec-1');

    assert.match(FULL_PROMPT, /<cron_source origin="cron" task_id="task-1" execution_id="exec-1"/);
    const record = await appendUserRecord(db, appId, generationId, FULL_PROMPT);
    const raw = db.prepare('SELECT message_json FROM sdk_message_records WHERE record_id=?').pluck().get(record.recordId) as string;
    assert.equal((JSON.parse(raw) as { content: string }).content, FULL_PROMPT, 'model-facing SDK record keeps the full prompt');

    lifecycle.markGenerationTerminal(appId, generationId, 1);
    finalizeGeneration(db, { appSessionId: appId, generationId });
    const { proof } = lifecycle.readPersistedGeneration(appId, generationId)!;
    const exact = readGenerationMessages(db, appId, generationId, proof.commitToken);
    assert.equal(exact.status, 200);
    if (exact.status !== 200) return;
    const exactMessages = exact.body.messages!;
    const exactUser = exactMessages.find(message => message.role === 'user');
    assert.equal(exactUser?.content, TASK_PROMPT, 'generation proof display strips header+tag and preserves the body tag');

    const current = await readAppHistory(db, appId);
    assert.equal(userContentForRecord(current, record.recordId), TASK_PROMPT);
    const staleCachedUser = current!.messages.find(message => message.sources?.some(source => source.recordId === record.recordId))!;
    const merged = mergeLiveMessages([{ ...staleCachedUser, content: FULL_PROMPT }], exactMessages);
    assert.equal(merged.find(message => message.id === record.recordId)?.content, TASK_PROMPT,
      'reconciling a stale pre-fix cache with exact proof replaces the display prefix');
    assert.equal((JSON.parse(raw) as { content: string }).content, FULL_PROMPT);
  } finally { db.close(); }
});

test('interactive messages and cron-origin runs without an execution binding keep tags verbatim', async () => {
  const db = setupDb();
  try {
    const interactiveApp = 'interactive-tag';
    seedSession(db, interactiveApp);
    const interactive = await appendUserRecord(db, interactiveApp, 'gen-interactive', FULL_PROMPT);
    const interactivePage = await readAppHistory(db, interactiveApp);
    assert.equal(userContentForRecord(interactivePage, interactive.recordId), FULL_PROMPT);

    const unboundApp = 'unbound-cron-origin';
    seedSession(db, unboundApp);
    const unboundGeneration = 'gen-unbound';
    const lifecycle = new StreamGenerationStore(db);
    lifecycle.registerStreamGeneration(unboundApp, unboundGeneration, 1, undefined, { originKind: 'cron' });
    const unbound = await appendUserRecord(db, unboundApp, unboundGeneration, FULL_PROMPT);
    lifecycle.markGenerationTerminal(unboundApp, unboundGeneration, 1);
    finalizeGeneration(db, { appSessionId: unboundApp, generationId: unboundGeneration });
    const unboundPage = await readAppHistory(db, unboundApp);
    assert.equal(userContentForRecord(unboundPage, unbound.recordId), FULL_PROMPT,
      'origin_kind alone is not reliable proof without the matching execution/task binding');
  } finally { db.close(); }
});

test('cron-owned recovered input display strips its prefix without mutating stored recovery content', async () => {
  const db = setupDb();
  try {
    const appId = 'cron-recovery-display';
    seedSession(db, appId);
    seedCronExecution(db, appId, 'task-recovery', 'exec-recovery');
    const generationId = 'gen-recovery';
    const storedContent = JSON.stringify([{ type: 'text', text: FULL_PROMPT }]);
    const lifecycle = new StreamGenerationStore(db);
    lifecycle.registerStreamGeneration(appId, generationId, Date.now(), {
      clientMessageId: 'temp-recovery', content: storedContent,
    }, { originKind: 'cron' });
    db.prepare('UPDATE cron_executions SET generation_id=? WHERE id=?').run(generationId, 'exec-recovery');
    lifecycle.interruptUncommittedInput(appId, generationId);

    const page = await readAppHistory(db, appId, { includeRecoveredInputs: true });
    const recovered = page?.messages.find(message => message._recoveredInput);
    assert.equal(recovered?.content, JSON.stringify([{ type: 'text', text: TASK_PROMPT }]));

    const stored = db.prepare('SELECT content FROM session_input_recovery WHERE app_session_id=? AND generation_id=?')
      .pluck().get(appId, generationId) as string;
    assert.equal(stored, storedContent, 'stored recovery input remains untouched for transcript/resume');
  } finally { db.close(); }
});
