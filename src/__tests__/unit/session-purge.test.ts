import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { saveSession } from '@zerone-agent/agent-sdk';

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
  const session = createSession('purge');
  updateSessionStatus(session.id, 'archived');
  updateSdkSessionId(session.id, 'sdk-purge');
  await saveSession('sdk-purge', [], { cwd: process.cwd() });
  fs.writeFileSync(path.join(session.workspace_directory, 'scratch.txt'), 'temporary');

  await purgeArchivedSession(getSession(session.id)!);

  assert.equal(fs.existsSync(path.join(os.homedir(), '.agents', 'sessions', 'sdk-purge')), false);
  assert.equal(fs.existsSync(session.workspace_directory), false);
  assert.equal(getSession(session.id), undefined);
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
