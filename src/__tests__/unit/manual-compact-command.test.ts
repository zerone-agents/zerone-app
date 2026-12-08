import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createSession, getDb, getSession, closeDb, StreamGenerationStore } from '../../lib/db';
import { appendAppMessage } from '../../lib/session-store/app-operations';
import { compactAppSession } from '../../lib/session-store/compact';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { createSQLiteSessionStore } from '../../lib/session-store/sqlite-store';
import { readAppHistory, readGenerationMessages } from '../../lib/session-store/app-history';
import { settleStreamGeneration } from '../../lib/session-store/stream-settlement';
import { mergeLiveMessages } from '../../lib/live-stream/reconcile-cache';
import type { Message } from '../../types';

for (const outcome of ['success', 'noop', 'failure'] as const) {
  test(`manual compact command survives ${outcome} and stays outside model context`, async t => {
    t.after(closeDb);
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 8) });
    const db = getDb();
    db.exec("UPDATE sdk_store_control SET cutover_state='active'");
    const session = createSession(`manual command ${outcome}`);
    if (outcome === 'noop') {
      // Registered SDK session without branches must also resume the UI-only append.
      const runtime = await createAppSessionRuntime(session.id, 'register-empty');
      await runtime.close();
    } else {
      for (let i = 0; i < 6; i++) {
        await appendAppMessage(session.id, 'user', `question ${i}`);
        t.mock.timers.tick(1000);
        await appendAppMessage(session.id, 'assistant', `answer ${i}`);
        t.mock.timers.tick(1000);
      }
    }
    const command = { messageId: `compact-command:${randomUUID()}`, content: 'Compress context(/compact)' };
    const pending: Message = { id: `temp-${command.messageId}`, sdk_message_id: command.messageId,
      session_id: session.id, role: 'user', content: JSON.stringify([{ type: 'text', text: command.content }]),
      created_at: new Date().toISOString() };
    const before = (await readAppHistory(db, session.id))!.messages;
    let providerCalls = 0;
    t.mock.method(globalThis, 'fetch', async (url: unknown, init?: RequestInit) => {
      assert.match(String(url), /^https:\/\/compact-test\.invalid\//);
      assert.ok(!String(init?.body).includes(command.content), 'UI command must never reach the summarizer');
      providerCalls++;
      t.mock.timers.tick(1000);
      if (outcome === 'failure') return Response.json({ error: { message: 'Invalid model for test' } }, { status: 400 });
      const frames = [
        { choices: [{ index: 0, delta: { content: 'Manual summary' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      ];
      return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } });
    });
    const lifecycle = new StreamGenerationStore(db);
    const generationId = `manual-${outcome}`;
    lifecycle.registerStreamGeneration(session.id, generationId, Date.now());
    const stream = compactAppSession(session.id, generationId, {
      cwd: os.homedir(), enableFileRevert: false, apiType: 'openai-completions', apiKey: 'test',
      baseURL: 'https://compact-test.invalid/v1', model: 'test', settingSources: [],
    }, undefined, command);
    let result;
    for (;;) {
      const next = await stream.next();
      if (next.done) { result = next.value; break; }
    }
    assert.equal(result.compacted, outcome === 'success');
    assert.equal(providerCalls, outcome === 'noop' ? 0 : 1);
    lifecycle.markGenerationTerminal(session.id, generationId, 1);
    await settleStreamGeneration(session.id, { generationId, terminalObserved: Promise.resolve(1) });
    const proof = lifecycle.readPersistedGeneration(session.id, generationId)!.proof;
    const handoff = readGenerationMessages(db, session.id, generationId, proof.commitToken);
    assert.equal(handoff.status, 200);
    const handoffMessages = handoff.body.messages as Message[];
    const durable = handoffMessages.find(message => message.sdk_message_id === command.messageId);
    assert.ok(durable, 'Accepted manual command must be included in its durable generation');
    assert.equal(durable.role, 'user');
    assert.equal(durable.created_at, pending.created_at);
    assert.ok(!durable.id.startsWith('temp-'));

    const merged = mergeLiveMessages([...before, pending], handoffMessages);
    assert.ok(!merged.some(message => message.id === pending.id));
    if (outcome === 'success') {
      assert.ok(merged.indexOf(durable) < merged.findIndex(message => message.content.includes('"type":"compact"')));
    }
    t.mock.timers.tick(1000);
    await appendAppMessage(session.id, 'user', 'Continue after compact');
    t.mock.timers.tick(1000);
    await appendAppMessage(session.id, 'assistant', 'New answer after compact');
    closeDb();
    const reopened = getDb();
    const history = (await readAppHistory(reopened, session.id))!.messages;
    const commands = history.filter(message => message.sdk_message_id === command.messageId);
    assert.equal(commands.length, 1, 'Exactly one command survives reopening SQLite');
    assert.ok(history.indexOf(commands[0]) < history.findIndex(message => message.content === 'Continue after compact'));
    const store = createSQLiteSessionStore(reopened, { now: Date.now, authorization: 'required', receiptRetentionMs: Infinity });
    const sid = getSession(session.id)!.sdk_session_id;
    const state = (await store.loadSession(sid))!;
    const context = JSON.stringify(await store.loadContext(sid, state.currentBranchId));
    assert.ok(!context.includes(command.content), 'UI-only command must not be reintroduced by later checkpoints');
    assert.ok(context.includes('Continue after compact'));
    closeDb();
  });
}

test('cancelled manual compaction retains the accepted command without a successful summary', async t => {
  t.after(closeDb);
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const session = createSession('cancelled manual command');
  for (let i = 0; i < 4; i++) {
    await appendAppMessage(session.id, 'user', `question ${i}`);
    await appendAppMessage(session.id, 'assistant', `answer ${i}`);
  }
  const command = { messageId: `compact-command:${randomUUID()}`, content: 'Compress context(/compact)' };
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  t.after(() => release());
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    assert.ok(!String(init?.body).includes(command.content));
    enter();
    await gate;
    return new Response('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'Cancelled summary' }, finish_reason: 'stop' }] })
      + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  });
  const abortController = new AbortController();
  const stream = compactAppSession(session.id, 'cancel-command', {
    cwd: os.homedir(), enableFileRevert: false, apiType: 'openai-completions', apiKey: 'test',
    baseURL: 'https://compact-test.invalid/v1', model: 'test', settingSources: [], abortController,
  }, { protectedQueries: 0, toolProtectedQueries: 0 }, command);
  const drained = (async () => { for (;;) { const next = await stream.next(); if (next.done) return next.value; } })();
  const rejected = assert.rejects(drained, { name: 'AbortError' });
  await entered;
  abortController.abort();
  release();
  await rejected;

  closeDb();
  const reopened = getDb();
  const history = (await readAppHistory(reopened, session.id))!.messages;
  assert.equal(history.filter(message => message.sdk_message_id === command.messageId).length, 1);
  assert.ok(!history.some(message => message.content.includes('"type":"compact"')));
  const runtime = await createAppSessionRuntime(session.id, 'after-cancel-command');
  await runtime.close();
});
