import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { closeDb, createSession, getDb, setCurrentAccountKey, StreamGenerationStore } from '../../lib/db';
import { buildOwnedCronPrompt } from '../../lib/cron/owner-executor';
import { readAppHistory } from '../../lib/session-store/app-history';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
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
