import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { NextRequest } from 'next/server';

import { closeDb, createSession, getSession } from '../../lib/db';

let tmpDir: string;
const originalDataDir = process.env.ZERONE_DATA_DIR;

function makeRequest(url: string, init?: ConstructorParameters<typeof NextRequest>[1]) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { NextRequest } = require('next/server') as typeof import('next/server');
  return new NextRequest(url, init);
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-session-archive-api-'));
  process.env.ZERONE_DATA_DIR = tmpDir;
  closeDb();
});

afterEach(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.ZERONE_DATA_DIR;
  else process.env.ZERONE_DATA_DIR = originalDataDir;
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
