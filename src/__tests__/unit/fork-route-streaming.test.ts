import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NextRequest } from 'next/server';

import {
  closeDb,
  createSession,
  getDb,
} from '../../lib/db';

import { appendAppMessage } from '../../lib/session-store/app-operations';
import { createAppOperationRuntime } from '../../lib/session-store/runtime';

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

test('rejects a fork while the source runtime holds its SDK lease', async () => {
  const forkRoute = await import('../../app/api/chat/fork/route');
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const source = createSession('Streaming source');
  await appendAppMessage(source.id, 'user', 'completed prompt');
  const completed = await appendAppMessage(source.id, 'assistant', 'completed response');
  const active = await createAppOperationRuntime(source.id);
  try {
    const response = await forkRoute.POST(makeRequest('http://localhost/api/chat/fork', {
      method: 'POST',
      body: JSON.stringify({ sessionId: source.id, source: completed.sources[0] }),
    }));
    assert.equal(response.status, 409);
    assert.equal((await response.json()).success, false);
    assert.equal(getDb().prepare('SELECT count(*) FROM chat_sessions').pluck().get(), 1);
  } finally { await active.close(); }
});
