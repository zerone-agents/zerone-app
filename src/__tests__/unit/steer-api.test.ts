import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { NextRequest } from 'next/server';

import { closeDb, createSession, getSession, setSessionRuntimeStatus } from '../../lib/db';

let tmpDir: string;
const originalDataDir = process.env.ZERONE_DATA_DIR;
const originalHome = process.env.HOME;

function makeRequest(body: unknown): NextRequest {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { NextRequest } = require('next/server') as typeof import('next/server');
  return new NextRequest('http://localhost/api/chat/steer', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-steer-api-'));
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

test('persists a steer request so the Agent worker can consume it', async () => {
  const { POST } = await import('../../app/api/chat/steer/route');
  const session = createSession('Steer handoff');
  setSessionRuntimeStatus(session.id, 'running');

  const response = await POST(makeRequest({ sessionId: session.id }));

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { pending: true });
  assert.equal(getSession(session.id)?.runtime_status, 'steering');
});

test('cancelling a steer request restores the active runtime state', async () => {
  const { POST } = await import('../../app/api/chat/steer/route');
  const session = createSession('Steer cancellation');
  setSessionRuntimeStatus(session.id, 'steering');

  const response = await POST(makeRequest({ sessionId: session.id, cancel: true }));

  assert.equal(response.status, 200);
  assert.equal(getSession(session.id)?.runtime_status, 'running');
});
