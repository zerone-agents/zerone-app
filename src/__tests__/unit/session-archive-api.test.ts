import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { NextRequest } from 'next/server';

import { closeDb, createSession, getSession, updateSessionStatus } from '../../lib/db';

let tmpDir: string;
const originalDataDir = process.env.ZERONE_DATA_DIR;
const originalHome = process.env.HOME;

function makeRequest(url: string, init?: ConstructorParameters<typeof NextRequest>[1]) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { NextRequest } = require('next/server') as typeof import('next/server');
  return new NextRequest(url, init);
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-session-archive-api-'));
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

test('lists archived sessions with the archived status filter', async () => {
  const { GET } = await import('../../app/api/chat/sessions/route');
  const { PATCH } = await import('../../app/api/chat/sessions/[id]/route');
  const active = createSession('Active');
  const archived = createSession('Archived');

  await PATCH(
    makeRequest(`http://localhost/api/chat/sessions/${archived.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'archived' }),
    }),
    { params: Promise.resolve({ id: archived.id }) },
  );

  const response = await GET(makeRequest('http://localhost/api/chat/sessions?status=archived'));
  const body = await response.json() as { sessions: Array<{ id: string; status: string }> };

  assert.equal(response.status, 200);
  assert.deepEqual(
    body.sessions.map((session) => ({ id: session.id, status: session.status })),
    [{ id: archived.id, status: 'archived' }],
  );
  assert.equal(getSession(active.id)?.status, 'active');
});

test('rejects an unknown session status', async () => {
  const { PATCH } = await import('../../app/api/chat/sessions/[id]/route');
  const session = createSession('Active');

  const response = await PATCH(
    makeRequest(`http://localhost/api/chat/sessions/${session.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'deleted' }),
    }),
    { params: Promise.resolve({ id: session.id }) },
  );

  assert.equal(response.status, 400);
  assert.equal(getSession(session.id)?.status, 'active');
});

test('allows binding a primary working directory once, but rejects replacing it', async () => {
  const { PATCH } = await import('../../app/api/chat/sessions/[id]/route');
  const session = createSession('Working directory session');

  const firstDirectory = path.join(tmpDir, 'first-project');
  const secondDirectory = path.join(tmpDir, 'second-project');
  const firstResponse = await PATCH(
    makeRequest(`http://localhost/api/chat/sessions/${session.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ working_directory: firstDirectory }),
    }),
    { params: Promise.resolve({ id: session.id }) },
  );

  assert.equal(firstResponse.status, 200);
  assert.equal(getSession(session.id)?.working_directory, firstDirectory);
  assert.equal(getSession(session.id)?.is_user_bound, true);

  const secondResponse = await PATCH(
    makeRequest(`http://localhost/api/chat/sessions/${session.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ working_directory: secondDirectory }),
    }),
    { params: Promise.resolve({ id: session.id }) },
  );

  assert.equal(secondResponse.status, 409);
  assert.equal(getSession(session.id)?.working_directory, firstDirectory);
});

test('rejects additional working directories', async () => {
  const { PATCH } = await import('../../app/api/chat/sessions/[id]/route');
  const session = createSession('Working directory session');

  const response = await PATCH(
    makeRequest(`http://localhost/api/chat/sessions/${session.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ extra_directories: [path.join(tmpDir, 'other-project')] }),
    }),
    { params: Promise.resolve({ id: session.id }) },
  );

  assert.equal(response.status, 400);
});

test('permanently deletes an archived session through the route', async () => {
  const { DELETE } = await import('../../app/api/chat/sessions/[id]/route');
  const session = createSession('Archived');
  updateSessionStatus(session.id, 'archived');

  const response = await DELETE(
    makeRequest(`http://localhost/api/chat/sessions/${session.id}`, { method: 'DELETE' }),
    { params: Promise.resolve({ id: session.id }) },
  );

  assert.equal(response.status, 200);
  assert.equal(getSession(session.id), undefined);
});

test('bulk deletion returns the archived session IDs that were purged', async () => {
  const { POST } = await import('../../app/api/chat/sessions/bulk-delete/route');
  const first = createSession('First archived');
  const second = createSession('Second archived');
  const excluded = createSession('Excluded archived');
  updateSessionStatus(first.id, 'archived');
  updateSessionStatus(second.id, 'archived');
  updateSessionStatus(excluded.id, 'archived');

  const response = await POST(makeRequest('http://localhost/api/chat/sessions/bulk-delete', {
    method: 'POST',
    body: JSON.stringify({ excludeIds: [excluded.id] }),
  }));
  const body = await response.json() as { deletedCount: number; deletedSessionIds: string[] };

  assert.equal(response.status, 200);
  assert.equal(body.deletedCount, 2);
  assert.deepEqual(new Set(body.deletedSessionIds), new Set([first.id, second.id]));
  assert.equal(getSession(first.id), undefined);
  assert.equal(getSession(second.id), undefined);
  assert.ok(getSession(excluded.id));
});

test('rejects permanent deletion of an active session', async () => {
  const { DELETE } = await import('../../app/api/chat/sessions/[id]/route');
  const session = createSession('Active');

  const response = await DELETE(
    makeRequest(`http://localhost/api/chat/sessions/${session.id}`, { method: 'DELETE' }),
    { params: Promise.resolve({ id: session.id }) },
  );

  assert.equal(response.status, 409);
  assert.notEqual(getSession(session.id), undefined);
});
