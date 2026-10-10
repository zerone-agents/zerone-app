import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, createSession, getDb } from '../../lib/db';
import { readSessionEvents } from '../../lib/session-store/events';

let tmpDir: string;
const originalDataDir = process.env.ZERONE_DATA_DIR;

function makeRequest(body: Record<string, unknown>) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { NextRequest } = require('next/server') as typeof import('next/server');
  return new NextRequest('http://localhost/api/chat/messages', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-error-message-'));
  process.env.ZERONE_DATA_DIR = tmpDir;
  closeDb();
});

afterEach(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.ZERONE_DATA_DIR;
  else process.env.ZERONE_DATA_DIR = originalDataDir;
});

test('persists one runtime error event per generation without adding SDK or App message bodies', async () => {
  const route = await import('../../app/api/chat/messages/route');
  const session = createSession('Error persistence');
  const requestBody = {
    session_id: session.id,
    role: 'error',
    content: 'usage limit reached',
    generation_id: 1723812345000,
  };

  const first = await route.POST(makeRequest(requestBody));
  const second = await route.POST(makeRequest(requestBody));
  const anotherGeneration = await route.POST(makeRequest({
    ...requestBody,
    generation_id: 1723812346000,
  }));

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(anotherGeneration.status, 200);

  const firstBody = await first.json() as { message: { id: string } };
  const secondBody = await second.json() as { message: { id: string } };
  assert.equal(firstBody.message.id, secondBody.message.id);

  const errors = readSessionEvents(getDb(),session.id);
  assert.equal(errors.length, 2);
  assert.deepEqual(errors.map((message) => message.content), [
    'usage limit reached',
    'usage limit reached',
  ]);
  assert.equal(getDb().prepare('SELECT count(*) FROM messages').pluck().get(),0);
  assert.equal(getDb().prepare('SELECT count(*) FROM sdk_message_records').pluck().get(),0);
});
