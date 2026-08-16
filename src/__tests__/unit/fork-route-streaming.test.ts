import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NextRequest } from 'next/server';

import {
  acquireSessionLock,
  addMessage,
  closeDb,
  createSession,
  getDb,
  getMessages,
} from '../../lib/db';

let tmpDir: string;
const originalDataDir = process.env.ZERONE_DATA_DIR;

function makeRequest(url: string, init: ConstructorParameters<typeof NextRequest>[1]) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { NextRequest } = require('next/server') as typeof import('next/server');
  return new NextRequest(url, init);
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-fork-streaming-'));
  process.env.ZERONE_DATA_DIR = tmpDir;
  closeDb();
});

afterEach(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.ZERONE_DATA_DIR;
  else process.env.ZERONE_DATA_DIR = originalDataDir;
});

test('forks a completed message while the source session is streaming', async () => {
  const forkRoute = await import('../../app/api/chat/fork/route');
  const source = createSession('Streaming source');
  addMessage(source.id, 'user', 'completed prompt');
  const completed = addMessage(source.id, 'assistant', 'completed response');
  const row = getDb().prepare('SELECT rowid FROM messages WHERE id = ?').get(completed.id) as { rowid: number };

  assert.equal(acquireSessionLock(source.id, 'active-stream', 'test', 300), true);

  const response = await forkRoute.POST(makeRequest('http://localhost/api/chat/fork', {
    method: 'POST',
    body: JSON.stringify({ sessionId: source.id, rowid: row.rowid }),
  }));
  const body = await response.json() as {
    success: boolean;
    newSessionId: string;
    copiedCount: number;
    sdkForked: boolean;
  };

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.copiedCount, 2);
  assert.equal(body.sdkForked, false);
  assert.deepEqual(
    getMessages(body.newSessionId, { limit: 100 }).messages.map((message) => message.content),
    ['completed prompt', 'completed response'],
  );
});
