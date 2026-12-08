import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { POST } from '../../app/api/chat/compact/route';
import { createSession, createProvider, getDb, closeDb, acquireSessionLock, releaseSessionLock, StreamGenerationStore } from '../../lib/db';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { readAppHistory } from '../../lib/session-store/app-history';
import { getStreamRegistry } from '../../lib/stream-registry';

const request = (body: unknown) => new NextRequest('http://localhost/api/chat/compact', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

test('compact route saves the accepted display command and rejects invalid or busy attempts', async t => {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const provider = createProvider({ name: 'Compact route test', protocol: 'openai', api_key: 'test', base_url: 'https://compact-test.invalid/v1' });
  const session = createSession('compact route', 'test', undefined, process.env.HOME, undefined, provider.id);
  const runtime = await createAppSessionRuntime(session.id, 'register-empty');
  await runtime.close();
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('An empty compact must not call a provider'); });
  const registry = getStreamRegistry();
  t.after(() => { registry.dispose(); closeDb(); });
  const command = { sessionId: session.id, displayMessage: 'Compress context(/compact)', clientMessageId: `compact-command:${randomUUID()}` };
  for (const body of [
    { ...command, displayMessage: {} },
    { ...command, displayMessage: '' },
    { ...command, displayMessage: 'x'.repeat(1001) },
    { ...command, clientMessageId: 'arbitrary-existing-message' },
    { sessionId: session.id, clientMessageId: command.clientMessageId },
  ]) assert.equal((await POST(request(body))).status, 400);
  assert.equal(acquireSessionLock(session.id, 'other-request', 'test', 600), true);
  try { assert.equal((await POST(request(command))).status, 409); }
  finally { releaseSessionLock(session.id, 'other-request'); }
  assert.deepEqual((await readAppHistory(db, session.id))!.messages, []);

  const accepted = await POST(request(command));
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).started, true);
  const lifecycle = new StreamGenerationStore(db);
  const generation = lifecycle.listGenerationInventory(session.id).activeGeneration!;
  for (let attempt = 0; attempt < 200 && !lifecycle.readPersistedGeneration(session.id, generation.generationId); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(lifecycle.readPersistedGeneration(session.id, generation.generationId), 'Accepted command must settle durably even when nothing needs compaction');
  const history = (await readAppHistory(db, session.id))!.messages;
  assert.equal(history.length, 1);
  assert.equal(history[0].role, 'user');
  assert.equal(history[0].sdk_message_id, command.clientMessageId);
  assert.equal(history[0].content, command.displayMessage);
});
