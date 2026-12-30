import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { closeDb, createSession, getDb, setCurrentAccountKey, StreamGenerationStore } from '../../lib/db';
import { buildOwnedCronPrompt } from '../../lib/cron/owner-executor';
import { readAppHistory } from '../../lib/session-store/app-history';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { appendAppMessage, rollbackAppMessage } from '../../lib/session-store/app-operations';
import { finalizeGeneration } from '../../lib/session-store/generation';
import { forkAppSession } from '../../lib/session-store/app-fork';

const ACCOUNT_KEY = JSON.stringify(['tenant-m', 'user-m']);
const BODY = '迁移正文';
const PROMPT = buildOwnedCronPrompt({
  task: { id: 'task-m', name: '迁移任务', cron: '*/5 * * * *', prompt: BODY, createdAt: 1 },
  executionId: 'exec-m', coalescedCount: 1, scheduledStart: 1, scheduledEnd: 2,
});

function userContent(page: Awaited<ReturnType<typeof readAppHistory>>, recordId: string): string | undefined {
  const message = page?.messages.find(item => item.sources?.some(source => source.recordId === recordId));
  if (typeof message?.content !== 'string') return undefined;
  try {
    const parsed = JSON.parse(message.content) as Array<{ type?: string; text?: string }>;
    if (Array.isArray(parsed)) return parsed.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n');
  } catch { /* plain string content */ }
  return message.content;
}

function insertTaskAndExecution(db: Database.Database, appId: string, taskId: string, executionId: string) {
  const sessionRow = db.prepare('SELECT sdk_cwd, working_directory, workspace_directory FROM chat_sessions WHERE id=?')
    .get(appId) as { sdk_cwd?: string | null; working_directory?: string | null; workspace_directory?: string | null };
  const workspace = sessionRow.sdk_cwd || sessionRow.working_directory || sessionRow.workspace_directory || '';
  db.prepare(`INSERT INTO cron_tasks
    (id, name, cron, prompt, created_at, enabled, owner_session_id, owner_account_id, owner_workspace)
    VALUES (?, '迁移任务', '*/5 * * * *', ?, 1, 1, ?, ?, ?)`)
    .run(taskId, BODY, appId, ACCOUNT_KEY, workspace);
  db.prepare(`INSERT INTO cron_executions
    (id, cron_task_id, session_id, prompt, status, window_state, coalesced_count, claim_epoch, input_client_message_id)
    VALUES (?, ?, ?, ?, 'running', 'claimed', 1, 2, ?)`)
    .run(executionId, taskId, appId, PROMPT, `temp-${crypto.randomUUID()}`);
}

async function appendOldCronMessage(db: Database.Database, appId: string, generationId: string, lifecycle: StreamGenerationStore) {
  // Old builds registered origin_kind='cron' without durable attribution; the
  // execution binding was written separately at claim time.
  lifecycle.registerStreamGeneration(appId, generationId, Date.now(), {
    clientMessageId: `temp-${crypto.randomUUID()}`, content: PROMPT,
  }, { originKind: 'cron' });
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
  return identity;
}

test('initDb backfills durable attribution only for legacy Cron rows with complete surviving evidence', async () => {
  closeDb();
  setCurrentAccountKey(ACCOUNT_KEY);
  let db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  try {
    // Complete legacy evidence: cron generation + execution/session binding + owning task + input receipt.
    const ownedAppId = createSession('Legacy owned cron').id;
    insertTaskAndExecution(db, ownedAppId, 'task-old', 'exec-old');
    const ownedGen = 'gen-old-owned';
    const lifecycle = new StreamGenerationStore(db);
    const ownedIdentity = await appendOldCronMessage(db, ownedAppId, ownedGen, lifecycle);
    db.prepare('UPDATE cron_executions SET generation_id=? WHERE id=?').run(ownedGen, 'exec-old');
    assert.equal(
      db.prepare('SELECT cron_source_attributed FROM stream_generations WHERE generation_id=?').pluck().get(ownedGen),
      0,
      'pre-upgrade generation not yet durably attributed',
    );
    assert.equal(
      db.prepare(`SELECT COUNT(*) FROM message_annotations WHERE record_id=? AND block_id='' AND json_extract(attributes_json,'$.cronSource')=1`)
        .pluck().get(ownedIdentity.recordId),
      0,
      'pre-upgrade receipt not yet annotated',
    );

    // Incomplete legacy evidence: origin_kind='cron' + input receipt, but no execution/task binding.
    const missingAppId = createSession('Legacy missing evidence').id;
    const missingGen = 'gen-old-missing';
    const missingIdentity = await appendOldCronMessage(db, missingAppId, missingGen, lifecycle);

    closeDb();
    db = getDb(); // re-init runs migrations + backfill

    assert.equal(
      db.prepare('SELECT cron_source_attributed FROM stream_generations WHERE generation_id=?').pluck().get(ownedGen),
      1,
    );
    assert.equal(
      db.prepare(`SELECT COUNT(*) FROM message_annotations WHERE record_id=? AND block_id='' AND json_extract(attributes_json,'$.cronSource')=1`)
        .pluck().get(ownedIdentity.recordId),
      1,
    );
    assert.equal(
      db.prepare('SELECT cron_source_attributed FROM stream_generations WHERE generation_id=?').pluck().get(missingGen),
      0,
      'legacy row missing execution evidence is not backfilled',
    );
    assert.equal(
      db.prepare(`SELECT COUNT(*) FROM message_annotations WHERE record_id=?`)
        .pluck().get(missingIdentity.recordId),
      0,
      'missing-evidence receipt gets no annotation',
    );

    // Original session strips before and after task/execution deletion, fork copy too.
    assert.equal(userContent(await readAppHistory(db, ownedAppId), ownedIdentity.recordId), BODY);
    const ownedPage = await readAppHistory(db, ownedAppId);
    const forkSource = ownedPage?.messages.find(m => m.sources?.some(s => s.recordId === ownedIdentity.recordId))?.forkSource;
    assert.ok(forkSource);
    const { newSessionId } = await forkAppSession(ownedAppId, forkSource);
    const forkPage = await readAppHistory(db, newSessionId);
    const forkRecordId = forkPage?.messages.find(m => m.role === 'user')?.sources?.[0]?.recordId;
    assert.ok(forkRecordId);

    db.prepare('DELETE FROM cron_executions WHERE id=?').run('exec-old');
    db.prepare('DELETE FROM cron_tasks WHERE id=?').run('task-old');

    assert.equal(userContent(await readAppHistory(db, ownedAppId), ownedIdentity.recordId), BODY,
      'original session hides prefix after deleting legacy task/execution rows');
    assert.equal(userContent(await readAppHistory(db, newSessionId), forkRecordId), BODY,
      'fork keeps hiding prefix after upgrade and source row deletion');
    assert.equal(userContent(await readAppHistory(db, missingAppId), missingIdentity.recordId), PROMPT,
      'missing-evidence legacy row conservatively keeps the tag');

    const rawOriginal = JSON.parse(db.prepare('SELECT message_json FROM sdk_message_records WHERE record_id=?')
      .pluck().get(ownedIdentity.recordId) as string) as { content: string };
    assert.equal(rawOriginal.content, PROMPT, 'model-facing record untouched by backfill');

    // Re-running backfill via another reopen is idempotent and preserves the marker.
    closeDb();
    db = getDb();
    assert.equal(
      db.prepare('SELECT cron_source_attributed FROM stream_generations WHERE generation_id=?').pluck().get(ownedGen),
      1,
    );
    assert.equal(
      db.prepare(`SELECT COUNT(*) FROM message_annotations WHERE session_id=? AND record_id=? AND block_id='' AND json_extract(attributes_json,'$.cronSource')=1`)
        .pluck().get(ownedIdentity.sessionId, ownedIdentity.recordId),
      1,
    );
    assert.equal(userContent(await readAppHistory(db, ownedAppId), ownedIdentity.recordId), BODY);
    assert.equal(userContent(await readAppHistory(db, missingAppId), missingIdentity.recordId), PROMPT);
  } finally { closeDb(); }
});

function annotatedBranchIds(db: Database.Database, sdkSessionId: string, recordId: string): string[] {
  return (db.prepare(`SELECT branch_id FROM message_annotations
    WHERE session_id=? AND record_id=? AND block_id='' AND json_extract(attributes_json,'$.cronSource')=1
    ORDER BY branch_id`).pluck().all(sdkSessionId, recordId)) as string[];
}

function branchRecordIdsWithRecord(db: Database.Database, sdkSessionId: string, recordId: string): string[] {
  return (db.prepare(`SELECT branch_id FROM sdk_branch_records
    WHERE session_id=? AND record_id=? ORDER BY branch_id`).pluck().all(sdkSessionId, recordId)) as string[];
}

test('upgrade backfills pre-existing fork sessions retaining the Cron record and skips already-true booleans', async () => {
  closeDb();
  setCurrentAccountKey(ACCOUNT_KEY);
  let db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  try {
    const appId = createSession('Pre-upgrade fork').id;
    insertTaskAndExecution(db, appId, 'task-pre-fork', 'exec-pre-fork');
    const lifecycle = new StreamGenerationStore(db);
    const identity = await appendOldCronMessage(db, appId, 'gen-pre-fork', lifecycle);
    db.prepare('UPDATE cron_executions SET generation_id=? WHERE id=?').run('gen-pre-fork', 'exec-pre-fork');

    // Pre-upgrade fork: old builds copied records but no Cron marker.
    const sourcePage = await readAppHistory(db, appId);
    const forkSource = sourcePage?.messages.find(m => m.sources?.some(s => s.recordId === identity.recordId))?.forkSource;
    assert.ok(forkSource);
    const { newSessionId: forkAppId } = await forkAppSession(appId, forkSource);
    const forkPageBefore = await readAppHistory(db, forkAppId);
    const forkMessage = forkPageBefore?.messages.find(m => m.role === 'user');
    const forkRecordId = forkMessage?.sources?.[0]?.recordId;
    assert.ok(forkRecordId);
    assert.equal(forkRecordId, identity.recordId, 'fork keeps the same immutable record reference');
    assert.equal(userContent(forkPageBefore, forkRecordId), PROMPT, 'old fork leaks the envelope before upgrade');
    const forkSdkSessionId = forkMessage!.sources![0].sessionId;
    assert.notEqual(forkSdkSessionId, identity.sessionId);

    // Existing boolean-true row with non-canonical JSON must be skipped untouched.
    const untouchedJson = '{"durationMs": 7, "cronSource": true}';
    db.prepare(`INSERT INTO message_annotations(session_id,branch_id,message_id,record_id,block_id,attributes_json)
      VALUES (?,?,?,?,'',?)`).run(identity.sessionId, identity.branchId, identity.messageId, identity.recordId, untouchedJson);

    closeDb();
    db = getDb(); // upgrade

    assert.equal(userContent(await readAppHistory(db, forkAppId), forkRecordId), BODY,
      'pre-upgrade fork session hides the Cron envelope after upgrade backfill');
    assert.equal(userContent(await readAppHistory(db, appId), identity.recordId), BODY);
    assert.deepEqual(annotatedBranchIds(db, forkSdkSessionId, forkRecordId), [forkMessage!.sources![0].branchId],
      'fork session branch that retains the record is annotated');
    assert.equal(
      db.prepare(`SELECT attributes_json FROM message_annotations
        WHERE session_id=? AND branch_id=? AND record_id=? AND block_id=''`).pluck()
        .get(identity.sessionId, identity.branchId, identity.recordId),
      untouchedJson,
      'already cronSource=true row is skipped without rewriting JSON',
    );
    assert.equal(
      db.prepare(`SELECT json_type(attributes_json,'$.cronSource') FROM message_annotations
        WHERE session_id=? AND record_id=? AND block_id=''`).pluck().get(forkSdkSessionId, forkRecordId),
      'true',
      'new backfill annotation stores a JSON boolean',
    );

    db.prepare('DELETE FROM cron_executions WHERE id=?').run('exec-pre-fork');
    db.prepare('DELETE FROM cron_tasks WHERE id=?').run('task-pre-fork');
    assert.equal(userContent(await readAppHistory(db, appId), identity.recordId), BODY);
    assert.equal(userContent(await readAppHistory(db, forkAppId), forkRecordId), BODY);
    const raw = JSON.parse(db.prepare('SELECT message_json FROM sdk_message_records WHERE record_id=?')
      .pluck().get(identity.recordId) as string) as { content: string };
    assert.equal(raw.content, PROMPT, 'model record unchanged');
  } finally { closeDb(); }
});

test('upgrade backfills branches retained before pre-upgrade rollback so later fork strips, without marking branches missing the record', async () => {
  closeDb();
  setCurrentAccountKey(ACCOUNT_KEY);
  let db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  try {
    // Scenario: old Cron -> ordinary append -> rollback only ordinary, all before upgrade.
    const appId = createSession('Pre-upgrade rollback').id;
    await appendAppMessage(appId, 'user', '第一条普通消息');
    insertTaskAndExecution(db, appId, 'task-pre-rb', 'exec-pre-rb');
    const lifecycle = new StreamGenerationStore(db);
    const cronIdentity = await appendOldCronMessage(db, appId, 'gen-pre-rb', lifecycle);
    db.prepare('UPDATE cron_executions SET generation_id=? WHERE id=?').run('gen-pre-rb', 'exec-pre-rb');
    const ordinary = await appendAppMessage(appId, 'user', '后续普通消息');
    const rolledBack = await rollbackAppMessage(appId, ordinary.sources[0]);
    assert.equal(rolledBack.deletedCount, 1);
    assert.equal(
      db.prepare('SELECT COUNT(*) FROM message_annotations WHERE record_id=?').pluck().get(cronIdentity.recordId),
      0,
      'old build wrote no Cron annotation before upgrade',
    );

    // Separate session: rollback before the Cron record creates a branch that never had it.
    const noRecordAppId = createSession('Pre-upgrade rollback before cron').id;
    const keptEarlier = await appendAppMessage(noRecordAppId, 'user', '保留的普通消息');
    const earlier = await appendAppMessage(noRecordAppId, 'user', '回退点普通消息');
    insertTaskAndExecution(db, noRecordAppId, 'task-no-rec', 'exec-no-rec');
    const noRecordCron = await appendOldCronMessage(db, noRecordAppId, 'gen-no-rec', lifecycle);
    db.prepare('UPDATE cron_executions SET generation_id=? WHERE id=?').run('gen-no-rec', 'exec-no-rec');
    const removed = await rollbackAppMessage(noRecordAppId, earlier.sources[0]);
    assert.ok(removed.deletedCount >= 1);
    const removedBranchId = db.prepare('SELECT current_branch_id FROM sdk_sessions WHERE session_id=?')
      .pluck().get(noRecordCron.sessionId) as string;

    // Pre-seed a numeric legacy boolean on one retained branch to verify normalization.
    const retainedBranchesBefore = branchRecordIdsWithRecord(db, cronIdentity.sessionId, cronIdentity.recordId);
    assert.ok(retainedBranchesBefore.length >= 2, 'rollback branch and original branch both retain the record');
    const numericBranch = retainedBranchesBefore[0];
    db.prepare(`INSERT INTO message_annotations(session_id,branch_id,message_id,record_id,block_id,attributes_json)
      VALUES (?,?,?,?,'',?)`).run(cronIdentity.sessionId, numericBranch, cronIdentity.messageId, cronIdentity.recordId,
        '{"durationMs": 9, "cronSource": 1}');

    closeDb();
    db = getDb(); // upgrade

    const retainedBranches = branchRecordIdsWithRecord(db, cronIdentity.sessionId, cronIdentity.recordId);
    assert.deepEqual(annotatedBranchIds(db, cronIdentity.sessionId, cronIdentity.recordId), retainedBranches,
      'every branch retaining the record in sdk_branch_records is annotated');
    assert.equal(
      db.prepare(`SELECT json_type(attributes_json,'$.cronSource') FROM message_annotations
        WHERE session_id=? AND branch_id=? AND record_id=? AND block_id=''`).pluck()
        .get(cronIdentity.sessionId, numericBranch, cronIdentity.recordId),
      'true',
    );
    assert.equal(
      db.prepare(`SELECT json_extract(attributes_json,'$.durationMs') FROM message_annotations
        WHERE session_id=? AND branch_id=? AND record_id=? AND block_id=''`).pluck()
        .get(cronIdentity.sessionId, numericBranch, cronIdentity.recordId),
      9,
      'normalizing legacy boolean preserves other annotation keys',
    );

    const noRecordBranches = branchRecordIdsWithRecord(db, noRecordCron.sessionId, noRecordCron.recordId);
    const noRecordAnnotations = annotatedBranchIds(db, noRecordCron.sessionId, noRecordCron.recordId);
    assert.deepEqual(noRecordAnnotations, noRecordBranches,
      'only branches actually retaining the record are annotated');
    assert.ok(!noRecordBranches.includes(removedBranchId), 'rollback branch before Cron lacks the record');
    assert.ok(!noRecordAnnotations.includes(removedBranchId), 'branch missing the record is not mis-marked');

    // Fork after upgrade from the retained Cron message must strip in the new session.
    const sourcePage = await readAppHistory(db, appId);
    const cronMessage = sourcePage?.messages.find(m => m.sources?.some(s => s.recordId === cronIdentity.recordId));
    assert.ok(cronMessage?.forkSource, 'Cron message is on the current rollback branch');
    const { newSessionId: forkAppId } = await forkAppSession(appId, cronMessage.forkSource);
    const forkPage = await readAppHistory(db, forkAppId);
    const forkCronRecordId = forkPage?.messages.find(m => m.role === 'user')?.sources?.[0]?.recordId;
    assert.ok(forkCronRecordId);
    assert.equal(userContent(forkPage, cronIdentity.recordId), BODY,
      'post-upgrade fork from pre-upgrade rollback branch strips via copied marker');
    assert.equal(userContent(await readAppHistory(db, appId), cronIdentity.recordId), BODY);
    const noRecordPage = await readAppHistory(db, noRecordAppId);
    assert.ok(!noRecordPage?.messages.some(m => m.sources?.some(s => s.recordId === noRecordCron.recordId)),
      'rollback branch before Cron does not expose the Cron record');

    // Forking the no-record branch must not inherit a marker for the removed record.
    const noRecordFirst = noRecordPage?.messages.find(m => m.sources?.some(s => s.recordId === keptEarlier.sources[0].recordId));
    assert.ok(noRecordFirst?.forkSource);
    const { newSessionId: noRecordForkAppId } = await forkAppSession(noRecordAppId, noRecordFirst.forkSource);
    const noRecordForkSdkSessionId = db.prepare('SELECT sdk_session_id FROM chat_sessions WHERE id=?')
      .pluck().get(noRecordForkAppId) as string;
    assert.deepEqual(annotatedBranchIds(db, noRecordForkSdkSessionId, noRecordCron.recordId), [],
      'fork of a branch without the Cron record gets no marker');

    db.prepare('DELETE FROM cron_executions WHERE id=?').run('exec-pre-rb');
    db.prepare('DELETE FROM cron_tasks WHERE id=?').run('task-pre-rb');
    assert.equal(userContent(await readAppHistory(db, appId), cronIdentity.recordId), BODY);
    assert.equal(userContent(await readAppHistory(db, forkAppId), cronIdentity.recordId), BODY);
    const raw = JSON.parse(db.prepare('SELECT message_json FROM sdk_message_records WHERE record_id=?')
      .pluck().get(cronIdentity.recordId) as string) as { content: string };
    assert.equal(raw.content, PROMPT, 'model record unchanged');
  } finally { closeDb(); }
});
