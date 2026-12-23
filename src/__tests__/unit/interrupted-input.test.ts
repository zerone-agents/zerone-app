import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { closeDb, createSession, getDb, StreamGenerationStore } from '../../lib/db';
import { getStreamRegistry } from '../../lib/stream-registry';
import { collectStreamResponse } from '../../app/api/chat/_stream-collector';
import { GET } from '../../app/api/chat/sessions/[id]/messages/route';
import { appendAppMessage, rollbackAppMessage } from '../../lib/session-store/app-operations';
import { readAppHistory } from '../../lib/session-store/app-history';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { settleStreamGeneration } from '../../lib/session-store/stream-settlement';
import type { AgentRuntimeEvent, MessagesResponse } from '../../types';

async function page(id: string, query = ''): Promise<MessagesResponse> {
  const response = await GET(new NextRequest('http://localhost/messages' + query), { params: Promise.resolve({ id }) });
  assert.equal(response.status, 200);
  return response.json();
}

const input = { clientMessageId: 'temp-' + crypto.randomUUID(), content: JSON.stringify([{ type: 'text', text: '原始指令' }]) };

async function interrupt(id: string, send = input) {
  const lifecycle = new StreamGenerationStore(getDb());
  const { collectorStream, generation } = getStreamRegistry().register(id, () => new ReadableStream<AgentRuntimeEvent>({
    start(controller) {
      controller.enqueue({ type: 'text', data: 'partial preview' });
      controller.enqueue({ type: 'error', data: 'interrupted' });
      controller.close();
    },
  }), { sdkSessionId: '', lifecycle, input: send });
  await collectStreamResponse(collectorStream, id, {}, undefined, generation);
  return generation.generationId;
}

test('unsealed turn keeps the original input before the error and later turns, including after reopen', async t => {
  t.after(() => { getStreamRegistry().dispose(); closeDb(); });
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const { id } = createSession('Interrupted');
  const generationId = await interrupt(id);
  const initial = (await page(id)).messages;
  assert.deepEqual(initial.map(m => m.content), [input.content, 'interrupted']);
  assert.deepEqual(initial[0]._recoveredInput, { clientMessageId: input.clientMessageId });
  assert.equal(initial[0].sources, undefined);
  const lifecycle = new StreamGenerationStore(getDb());
  assert.equal(lifecycle.readPersistedGeneration(id, generationId), null);
  assert.equal(lifecycle.listGenerationInventory(id).activeGeneration?.state, 'interrupted');
  assert.equal(getStreamRegistry().getSnapshot(id, generationId), null, 'no proof will arrive to release the failed preview');
  await appendAppMessage(id, 'user', '继续');
  await appendAppMessage(id, 'assistant', '完成');
  await appendAppMessage(id, 'user', '下一轮');
  closeDb();
  const reopened = (await page(id)).messages;
  assert.deepEqual(reopened.map(m => m.content), [input.content, 'interrupted', '继续', '完成', '下一轮']);
  assert.deepEqual(reopened.slice(0, 2), initial);
  assert.deepEqual((await readAppHistory(getDb(), id))!.messages.map(m => m.content), ['interrupted', '继续', '完成', '下一轮']);
});

test('same-millisecond interruptions stay paired between their preceding and following turns', async t => {
  t.after(() => { getStreamRegistry().dispose(); closeDb(); });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const { id } = createSession('Simultaneous');
  await appendAppMessage(id, 'user', '之前');
  const first = await interrupt(id);
  const second = await interrupt(id, { ...input, clientMessageId: 'temp-' + crypto.randomUUID() });
  await appendAppMessage(id, 'user', '继续');
  const messages = (await page(id)).messages;
  assert.deepEqual(messages.map(m => m._recoveredInput ? m.id : m.content),
    ['之前', 'recovery:' + first, 'interrupted', 'recovery:' + second, 'interrupted', '继续']);
});

test('a synchronous launch rejection does not become a recovered send after restart', async t => {
  t.after(() => { getStreamRegistry().dispose(); closeDb(); });
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const { id } = createSession('Rejected');
  const lifecycle = new StreamGenerationStore(getDb());
  assert.throws(() => getStreamRegistry().register(id, () => { throw new Error('not started'); },
    { sdkSessionId: '', lifecycle, input }), /not started/);
  lifecycle.interruptUncommittedGenerations(Date.now());
  closeDb();
  assert.deepEqual((await page(id)).messages, []);
});

test('undo hides only discarded recoveries and their errors, including across pages and reopen', async t => {
  t.after(() => { getStreamRegistry().dispose(); closeDb(); });
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const { id } = createSession('Rollback');
  const other = createSession('Other');
  await appendAppMessage(id, 'user', 'preserved');
  await interrupt(id);
  const kept = (await page(id)).messages;
  const next = await appendAppMessage(id, 'user', 'discarded');
  await interrupt(id, { ...input, clientMessageId: 'temp-' + crypto.randomUUID() });
  assert.equal((await page(id)).messages.length, 6);
  assert.deepEqual((await page(other.id)).messages, []);
  const last = await page(id, '?limit=3');
  assert.ok(last.nextCursor);
  const before = await page(id, '?limit=3&cursor=' + last.nextCursor);
  assert.deepEqual(before.messages, kept);
  await rollbackAppMessage(id, next.sources[0]);
  closeDb();
  assert.deepEqual((await page(id)).messages.map(m => m.id), kept.map(m => m.id));
  assert.deepEqual((await readAppHistory(getDb(), id))!.messages.map(m => m.content), ['preserved', 'interrupted']);
});

test('a committed main input supersedes its copy even when later handoff fails', async t => {
  t.after(closeDb);
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  for (const failHandoff of [false, true]) {
    const { id } = createSession('Committed before interruption');
    const generationId = crypto.randomUUID();
    const lifecycle = new StreamGenerationStore(getDb());
    lifecycle.registerStreamGeneration(id, generationId, Date.now(), input);
    assert.deepEqual((await page(id)).messages, []);
    const runtime = await createAppSessionRuntime(id, generationId);
    const sid = runtime.agentOptions.sessionId!;
    try {
      await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator,
        { appSessionId: id, sessionId: sid, rootSessionId: sid }, { role: 'user', content: '原始指令' }, true));
    } finally { await runtime.close(); }
    lifecycle.markGenerationTerminal(id, generationId, 1);
    if (failHandoff) lifecycle.interruptUncommittedGenerations(Date.now());
    else await settleStreamGeneration(id, { generationId, terminalObserved: Promise.resolve(1) }, 'network');
    const users = (await page(id)).messages.filter(m => m.role === 'user');
    assert.deepEqual(users.map(m => m.content), ['原始指令']);
    assert.ok(users[0].sources?.length);
  }
});
