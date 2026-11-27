import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { NextRequest } from 'next/server';
import { appendAppMessage } from '../../lib/session-store/app-operations';

import {
  closeDb,
  createSession,
  getDb,
  getSession,
  updateSessionEffort,
  updateSessionModelSelectionId,
} from '../../lib/db';

let tmpDir: string;
const originalDataDir = process.env.ZERONE_DATA_DIR;
const originalHome = process.env.HOME;

function makeRequest(url: string, init?: ConstructorParameters<typeof NextRequest>[1]) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { NextRequest } = require('next/server') as typeof import('next/server');
  return new NextRequest(url, init);
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-session-model-selection-'));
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

test('creates, patches, and forks a session model selection ID', async () => {
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const sessionsRoute = await import('../../app/api/chat/sessions/route');
  const sessionRoute = await import('../../app/api/chat/sessions/[id]/route');
  const forkRoute = await import('../../app/api/chat/fork/route');

  const createResponse = await sessionsRoute.POST(
    makeRequest('http://localhost/api/chat/sessions', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Selection session',
        model: 'kimi-k2.5',
        model_selection_id: 'kimi-k3-2',
      }),
    }),
  );
  const createdBody = await createResponse.json() as {
    session: { id: string; model: string; model_selection_id: string };
  };

  assert.equal(createResponse.status, 201);
  assert.equal(createdBody.session.model, 'kimi-k2.5');
  assert.equal(createdBody.session.model_selection_id, 'kimi-k3-2');

  const patchResponse = await sessionRoute.PATCH(
    makeRequest(`http://localhost/api/chat/sessions/${createdBody.session.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ model_selection_id: 'anthropic-sonnet-4' }),
    }),
    { params: Promise.resolve({ id: createdBody.session.id }) },
  );
  const patchedBody = await patchResponse.json() as {
    session: { model: string; model_selection_id: string };
  };

  assert.equal(patchResponse.status, 200);
  assert.equal(patchedBody.session.model, 'kimi-k2.5');
  assert.equal(patchedBody.session.model_selection_id, 'anthropic-sonnet-4');

  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const message = await appendAppMessage(createdBody.session.id, 'user', 'fork from here');
  const forkResponse = await forkRoute.POST(
    makeRequest('http://localhost/api/chat/fork', {
      method: 'POST',
      body: JSON.stringify({ sessionId: createdBody.session.id, source: message.sources[0] }),
    }),
  );
  const forkBody = await forkResponse.json() as { success: boolean; newSessionId: string };
  const forked = getSession(forkBody.newSessionId);

  assert.equal(forkResponse.status, 200);
  assert.equal(forkBody.success, true);
  assert.equal(forked?.model, 'kimi-k2.5');
  assert.equal(forked?.model_selection_id, 'anthropic-sonnet-4');
});

test('adds model_selection_id to an existing database', () => {
  const legacySession = createSession('Legacy session');
  const dbPath = path.join(tmpDir, 'zerone.db');
  closeDb();

  const legacyDb = new Database(dbPath);
  const existingColumns = legacyDb.prepare('PRAGMA table_info(chat_sessions)').all() as Array<{ name: string }>;
  if (existingColumns.some((column) => column.name === 'model_selection_id')) {
    legacyDb.exec('ALTER TABLE chat_sessions DROP COLUMN model_selection_id');
  }
  legacyDb.close();

  const migratedColumns = getDb().prepare('PRAGMA table_info(chat_sessions)').all() as Array<{ name: string }>;
  assert.equal(migratedColumns.some((column) => column.name === 'model_selection_id'), true);
  assert.equal(getSession(legacySession.id)?.model_selection_id, '');
});

test('updating a model selection ID does not refresh the message activity timestamp', () => {
  const session = createSession('Selection timestamp');
  getDb().prepare("UPDATE chat_sessions SET updated_at = '2000-01-01 00:00:00' WHERE id = ?").run(session.id);

  updateSessionModelSelectionId(session.id, 'kimi-k3-2');

  const updated = getSession(session.id);
  assert.equal(updated?.model_selection_id, 'kimi-k3-2');
  assert.equal(updated?.updated_at, '2000-01-01 00:00:00');
});

test('persists effort on a session and clears it when unsupported', async () => {
  const sessionsRoute = await import('../../app/api/chat/sessions/route');
  const sessionRoute = await import('../../app/api/chat/sessions/[id]/route');
  const createResponse = await sessionsRoute.POST(
    makeRequest('http://localhost/api/chat/sessions', {
      method: 'POST',
      body: JSON.stringify({ title: 'Effort session', effort: 'high' }),
    }),
  );
  const created = await createResponse.json() as { session: { id: string; effort: string } };
  assert.equal(created.session.effort, 'high');

  const patchResponse = await sessionRoute.PATCH(
    makeRequest(`http://localhost/api/chat/sessions/${created.session.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ effort: '' }),
    }),
    { params: Promise.resolve({ id: created.session.id }) },
  );
  const patched = await patchResponse.json() as { session: { effort: string } };
  assert.equal(patchResponse.status, 200);
  assert.equal(patched.session.effort, '');

  updateSessionEffort(created.session.id, 'low');
  assert.equal(getSession(created.session.id)?.effort, 'low');
});

test('does not refresh the session timestamp when effort is unchanged', () => {
  const session = createSession('Stable effort', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, 'high');
  getDb().prepare("UPDATE chat_sessions SET updated_at = '2000-01-01 00:00:00' WHERE id = ?").run(session.id);

  updateSessionEffort(session.id, 'high');

  assert.equal(getSession(session.id)?.updated_at, '2000-01-01 00:00:00');
});
