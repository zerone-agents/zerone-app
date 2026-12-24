import assert from 'node:assert/strict';
import os from 'node:os';
import test from 'node:test';
import { createSessionManagerV2 } from '@zerone-agent/agent-sdk/store';
import { NextRequest } from 'next/server';
import { streamChat } from '../../lib/agent-client';
import { closeDb, createProvider, createSession, getDb, StreamGenerationStore } from '../../lib/db';
import { stopMemoryService } from '../../lib/memory/service';
import { getStreamRegistry } from '../../lib/stream-registry';
import { mergeLiveMessages } from '../../lib/live-stream/reconcile-cache';
import { collectStreamResponse } from '../../app/api/chat/_stream-collector';
import { GET } from '../../app/api/chat/sessions/[id]/messages/route';
import { appendAppMessage, reviseAppMessage, rollbackAppMessage } from '../../lib/session-store/app-operations';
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

test('an accepted input survives lease expiry exactly once in history and the resumed model request', async t => {
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  const cwd = process.env.ZERONE_DATA_DIR!;
  t.mock.method(os, 'homedir', () => cwd);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.after(async () => { getStreamRegistry().dispose(); await stopMemoryService(); closeDb(); });
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const { id } = createSession('Interrupted after acceptance');
  const provider = createProvider({
    name: 'offline', protocol: 'openai', api_key: 'test', base_url: 'https://sdk-test.invalid/v1',
  });
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: unknown, init?: RequestInit) => {
    assert.match(String(url), /^https:\/\/sdk-test\.invalid\//);
    const { messages } = JSON.parse(String(init?.body));
    requests.push(JSON.stringify(messages.filter((m: { role: string }) => m.role === 'user')));
    const interrupted = requests.length === 2;
    // Simulate sleep during the model request: no heartbeat can renew the five-minute lease.
    if (interrupted) t.mock.timers.setTime(Date.now() + 360_000);
    const chunk = { choices: [{ index: 0, delta: { content: interrupted ? 'partial' : 'ok' }, finish_reason: null }] };
    const end = 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
    return new Response('data: ' + JSON.stringify(chunk) + '\n\n' + (interrupted ? '' : end),
      { headers: { 'content-type': 'text/event-stream' } });
  });
  async function send(prompt: string) {
    t.mock.timers.setTime(Date.now() + 1000);
    const clientMessageId = 'temp-' + crypto.randomUUID();
    const { collectorStream, generation } = getStreamRegistry().register(id, (abortController, generationId) =>
      streamChat({ sessionId: id, generationId, abortController, provider, prompt, model: 'test', workingDirectory: cwd }), {
      sdkSessionId: '', lifecycle: new StreamGenerationStore(getDb()),
      input: { clientMessageId, content: JSON.stringify([{ type: 'text', text: prompt }]) },
    });
    await collectStreamResponse(collectorStream, id, {}, undefined, generation);
    return { generationId: generation.generationId, clientMessageId };
  }
  await send('之前');
  const interrupted = await send('原始指令');
  const initial = (await page(id)).messages;
  assert.equal(initial.at(-1)?.role, 'error');
  const active = new StreamGenerationStore(getDb()).listGenerationInventory(id).activeGeneration;
  assert.equal(active?.state, 'interrupted');
  assert.equal(active.recoveredInputId, interrupted.clientMessageId);
  assert.equal(active.persistedProof, null);
  assert.equal(getStreamRegistry().getSnapshot(id, interrupted.generationId), null);
  assert.equal(initial.at(-2)?._recoveredInput, undefined);
  assert.equal(initial.at(-2)?._clientMessageId, interrupted.clientMessageId);
  assert.ok(initial.at(-2)?.sources?.length);
  await send('继续');
  assert.equal(requests.length, 3);
  assert.equal(requests[2].split('原始指令').length - 1, 1);
  assert.ok(requests[2].indexOf('原始指令') < requests[2].indexOf('继续'));
  getStreamRegistry().dispose();
  closeDb();
  const reopened = (await page(id)).messages;
  const users = reopened.filter(m => m.role === 'user');
  assert.deepEqual(users.map(m => m.content), ['之前', '原始指令', '继续']);
  assert.deepEqual(reopened.slice(0, initial.length), initial);
  await rollbackAppMessage(id, users[1].sources![0]);
  assert.deepEqual((await page(id)).messages.map(m => m.role), ['user', 'assistant']);
});

test('a revised checkpoint replaces the provisional and cached input without duplicating it', async t => {
  t.after(closeDb);
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const { id } = createSession('Revised SDK input');
  const generationId = crypto.randomUUID();
  const lifecycle = new StreamGenerationStore(getDb());
  lifecycle.registerStreamGeneration(id, generationId, Date.now(), input);
  const runtime = await createAppSessionRuntime(id, generationId);
  const sid = runtime.agentOptions.sessionId!;
  let cached;
  try {
    const { identity } = await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator,
      { appSessionId: id, sessionId: sid, rootSessionId: sid }, { role: 'user', content: '原始指令' }, true));
    cached = (await page(id)).messages;
    const manager = createSessionManagerV2({ store: runtime.store, coordinator: runtime.coordinator });
    await runtime.run(() => manager.revise(sid, identity.messageId, 'revised input'));
  } finally { await runtime.close(); }
  lifecycle.markGenerationTerminal(id, generationId, 1);
  await settleStreamGeneration(id, { generationId, terminalObserved: Promise.resolve(1) });
  const { proof } = lifecycle.readPersistedGeneration(id, generationId)!;
  const exact = (await page(id, '?generationId=' + generationId + '&commitToken=' + proof.commitToken)).messages;
  const current = (await page(id)).messages;
  assert.deepEqual(exact, current);
  assert.deepEqual(current.map(m => m.content), ['revised input']);
  assert.deepEqual(mergeLiveMessages(cached, exact), current);
  assert.deepEqual(mergeLiveMessages([{ ...cached[0], id: input.clientMessageId, _clientMessageId: undefined }], exact), current);
});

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

test('undo after a revised predecessor retains the interrupted input and its error only while the predecessor remains', async t => {
  t.after(() => { getStreamRegistry().dispose(); closeDb(); });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const { id } = createSession('Revised predecessor');
  const first = await appendAppMessage(id, 'user', 'A');
  await reviseAppMessage(id, first.sources[0], 'A revised');
  await interrupt(id);
  const next = await appendAppMessage(id, 'user', 'C');
  const before = (await page(id)).messages;
  assert.deepEqual(before.map(m => m.content), ['A revised', input.content, 'interrupted', 'C']);
  await rollbackAppMessage(id, next.sources[0]);
  assert.deepEqual((await page(id)).messages.map(m => m.content), ['A', input.content, 'interrupted']);
  closeDb();
  const reopened = (await page(id)).messages;
  assert.deepEqual(reopened.slice(1), before.slice(1, 3));
  await rollbackAppMessage(id, reopened[0].sources![0]);
  assert.deepEqual((await page(id)).messages, []);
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
