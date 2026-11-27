import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'fs';
import fsPromises from 'node:fs/promises';
import os from 'os';
import path from 'path';
import { appendAppMessage } from '../../lib/session-store/app-operations';
import { createAppSessionRuntime,createBackgroundSessionRuntime } from '../../lib/session-store/runtime';
import {prepareOperation} from '@zerone-agent/agent-sdk/store';
import {createOperationJournal} from '../../lib/session-store/journal';

import { StreamRegistry } from '../../lib/stream-registry';
import { registerPendingPermission } from '../../lib/permission-registry';

import {
  addMessage,
  closeDb,
  createSession,
  getDb,
  getSession,
  purgeSessionDatabase,
  updateSdkSessionId,
  updateSessionStatus,
} from '../../lib/db';
import { purgeArchivedSession } from '../../lib/session-purge';
import type { AgentRuntimeEvent } from '../../types';
import { readSyncState } from '../../lib/sync/v2/state';

let tmpDir: string;
const originalDataDir = process.env.ZERONE_DATA_DIR;
const originalHome = process.env.HOME;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-session-purge-'));
  process.env.HOME = path.join(tmpDir, 'home');
  fs.mkdirSync(process.env.HOME, { recursive: true });
  process.env.ZERONE_DATA_DIR = tmpDir;
  closeDb();
});

afterEach(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.ZERONE_DATA_DIR;
  else process.env.ZERONE_DATA_DIR = originalDataDir;
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
});

test('purgeSessionDatabase removes direct and cascading records', () => {
  const session = createSession('archived');
  assert.equal(session.workspace_directory.startsWith(`${process.env.HOME}${path.sep}`), true);
  updateSessionStatus(session.id, 'archived');
  const message = addMessage(session.id, 'user', 'delete me');
  const db = getDb();
  db.prepare(
    'INSERT INTO channel_outbound_refs (id, channel_type, chat_id, zerone_session_id, platform_message_id) VALUES (?, ?, ?, ?, ?)',
  ).run('ref-1', 'test', 'chat-1', session.id, 'message-1');
  db.prepare(
    'INSERT INTO cron_executions (id, cron_task_id, session_id, prompt) VALUES (?, ?, ?, ?)',
  ).run('execution-1', 'task-1', session.id, 'prompt');

  assert.equal(purgeSessionDatabase(session.id), true);
  assert.equal(getSession(session.id), undefined);
  assert.equal(db.prepare('SELECT 1 FROM messages WHERE id = ?').get(message.id), undefined);
  assert.equal(db.prepare('SELECT 1 FROM message_texts WHERE message_id = ?').get(message.id), undefined);
  assert.equal(db.prepare('SELECT 1 FROM channel_outbound_refs WHERE zerone_session_id = ?').get(session.id), undefined);
  assert.equal(db.prepare('SELECT 1 FROM cron_executions WHERE session_id = ?').get(session.id), undefined);
});

test('StreamRegistry remove drops a terminal snapshot', async () => {
  const registry = new StreamRegistry();
  registry.register('archived-session', () => new ReadableStream<AgentRuntimeEvent>({
    start(controller) {
      controller.close();
    },
  }), { sdkSessionId: '' });
  await registry.waitForCompletion('archived-session');
  registry.remove('archived-session');

  assert.equal(registry.getSnapshot('archived-session'), null);
  registry.dispose();
});

test('StreamRegistry immediately steers while waiting for the first model response', () => {
  const registry = new StreamRegistry();
  const sessionId = 'initial-response-steer-session';
  let runtimeSignal: AbortSignal | undefined;
  registry.register(sessionId, (abortController) => {
    runtimeSignal = abortController.signal;
    return new ReadableStream<AgentRuntimeEvent>({ start() {} });
  }, { sdkSessionId: '' });

  assert.equal(registry.requestSteer(sessionId), true);
  assert.equal(runtimeSignal?.aborted, true);
  assert.equal(registry.getSnapshot(sessionId)?.isSteered, true);
  registry.dispose();
});

test('StreamRegistry consumes a steering request with existing output only at a safe boundary', async () => {
  const registry = new StreamRegistry();
  const sessionId = 'steer-session';
  registry.register(sessionId, () => new ReadableStream<AgentRuntimeEvent>({
    start(controller) {
      controller.enqueue({ type: 'reasoning', data: 'working' });
    },
  }), { sdkSessionId: '' });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(registry.requestSteer(sessionId), true);
  assert.equal(registry.getSnapshot(sessionId)?.isSteered, undefined);
  assert.equal(registry.interruptAtSteerBoundary(sessionId), true);
  assert.equal(registry.getSnapshot(sessionId)?.phase, 'active');
  assert.equal(registry.interruptAtSteerBoundary(sessionId), false);
  registry.dispose();
});

test('purgeArchivedSession removes SDK transcript and its owned workspace', async () => {
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const session = createSession('purge');
  updateSessionStatus(session.id, 'archived');
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  await appendAppMessage(session.id,'user','delete SDK body');
  const sdkId=getSession(session.id)!.sdk_session_id;
  const background=await createBackgroundSessionRuntime({kind:'chat',appSessionId:session.id});
  const backgroundId=background.agentOptions.sessionId!;
  await background.close();
  const independent=await createBackgroundSessionRuntime({kind:'system',name:'dreaming'});
  const independentId=independent.agentOptions.sessionId!;
  await independent.close();
  fs.writeFileSync(path.join(session.workspace_directory, 'scratch.txt'), 'temporary');
  const syncBefore=readSyncState(getDb(),session.id)!;

  await purgeArchivedSession(getSession(session.id)!);

  assert.equal(getDb().prepare('SELECT deleted_at FROM sdk_sessions WHERE session_id=?').pluck().get(sdkId)!==null,true);
  assert.equal(getDb().prepare('SELECT deleted_at FROM sdk_sessions WHERE session_id=?').pluck().get(independentId),null);
  assert.ok(getDb().prepare('SELECT deleted_at FROM sdk_sessions WHERE session_id=?').pluck().get(backgroundId));
  await assert.rejects(background.store.saveTodos(backgroundId,prepareOperation(backgroundId,{kind:'save-todos',todos:[]})),/deleted|deleting/i);
  assert.equal(getDb().prepare('SELECT state FROM sdk_imports WHERE app_session_id=?').pluck().get(session.id),'deleted');
  assert.equal(fs.existsSync(session.workspace_directory), false);
  assert.equal(getSession(session.id), undefined);
  assert.equal(readSyncState(getDb(),session.id)?.deleted,true);
  assert.equal(readSyncState(getDb(),session.id)?.version,(BigInt(syncBefore.version)+BigInt(1)).toString());
});

test('filesystem purge failure keeps cloud deletion unconfirmed until successful retry',async t=>{
  const db=getDb(); db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const session=createSession('retry purge');
  await appendAppMessage(session.id,'user','body');
  updateSessionStatus(session.id,'archived');
  const before=readSyncState(db,session.id)!;
  const rm=t.mock.method(fsPromises,'rm',async()=>{throw Object.assign(new Error('denied'),{code:'EACCES'});});
  await assert.rejects(purgeArchivedSession(getSession(session.id)!),/denied/);
  assert.deepEqual(readSyncState(db,session.id),before);
  assert.ok(getSession(session.id));
  rm.mock.restore();
  await purgeArchivedSession(getSession(session.id)!);
  assert.equal(readSyncState(db,session.id)?.deleted,true);
  assert.equal(readSyncState(db,session.id)?.version,(BigInt(before.version)+BigInt(1)).toString());
});

test('purge keeps unknown pending payloads and refuses deletion until recovery',async()=>{
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const session=createSession('unknown purge');
  const db=getDb();db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  await appendAppMessage(session.id,'user','keep original');
  const sid=getSession(session.id)!.sdk_session_id;
  const prepared=prepareOperation(sid,{kind:'save-todos',todos:[]});
  await createOperationJournal(db).persist(prepared);
  updateSessionStatus(session.id,'archived');
  await assert.rejects(purgeArchivedSession(getSession(session.id)!),/requires recovery/);
  assert.ok(getSession(session.id));
  assert.equal(db.prepare('SELECT prepared_json FROM sdk_operation_journal WHERE operation_id=?').pluck().get(prepared.operationId),JSON.stringify(prepared));
  assert.equal(db.prepare('SELECT deleted_at FROM sdk_sessions WHERE session_id=?').pluck().get(sid),null);
  assert.equal(db.prepare('SELECT 1 FROM sdk_deleted_scopes WHERE app_scope_id=?').get(session.id),undefined);
});

test('purge refuses an unsettled SDK writer and retains its workspace and journal',async()=>{
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const session=createSession('busy purge');
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const runtime=await createAppSessionRuntime(session.id,'running');
  updateSessionStatus(session.id,'archived');
  try {
    await assert.rejects(purgeArchivedSession(getSession(session.id)!),/busy|producer|pending/i);
    assert.ok(getSession(session.id));
    assert.equal(fs.existsSync(session.workspace_directory),true);
    assert.ok(getDb().prepare('SELECT 1 FROM sdk_operation_journal WHERE app_session_id=?').get(session.id));
  } finally {await runtime.close();}
});

test('purgeArchivedSession retains an unsafe workspace session', async () => {
  const session = createSession('unsafe');
  updateSessionStatus(session.id, 'archived');
  getDb().prepare('UPDATE chat_sessions SET workspace_directory = ? WHERE id = ?').run(os.tmpdir(), session.id);

  await assert.rejects(() => purgeArchivedSession(getSession(session.id)!));

  assert.notEqual(getSession(session.id), undefined);
});

test('purgeArchivedSession accepts absent SDK transcript and workspace', async () => {
  const session = createSession('missing-files');
  updateSessionStatus(session.id, 'archived');
  updateSdkSessionId(session.id, 'missing-sdk-session');
  fs.rmSync(session.workspace_directory, { recursive: true, force: true });

  await purgeArchivedSession(getSession(session.id)!);

  assert.equal(getSession(session.id), undefined);
});

test('purgeArchivedSession deletes a user-bound session without removing its cwd', async () => {
  const workingDirectory = path.join(tmpDir, 'project');
  fs.mkdirSync(workingDirectory);
  const session = createSession('user-bound', undefined, undefined, workingDirectory);
  updateSessionStatus(session.id, 'archived');
  fs.rmSync(session.workspace_directory, { recursive: true, force: true });

  await purgeArchivedSession(getSession(session.id)!);

  assert.equal(fs.existsSync(workingDirectory), true);
  assert.equal(getSession(session.id), undefined);
});

test('purgeArchivedSession rejects pending permissions for the deleted session', async () => {
  const session = createSession('pending-permission');
  updateSessionStatus(session.id, 'archived');
  const pendingPermission = registerPendingPermission('purge-permission', session.id, { command: 'ls' });

  await purgeArchivedSession(getSession(session.id)!);

  assert.deepEqual(await pendingPermission, {
    behavior: 'deny',
    message: 'Session permanently deleted',
  });
});
