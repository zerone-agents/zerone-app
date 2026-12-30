import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { NextRequest } from 'next/server';
import {
  createSession, createProvider, closeDb, getDb,
} from '../../lib/db';
import { ContinueClaimStore } from '../../lib/db/continue-claims';
import { getPendingCollect } from '../../lib/pending-collects';
import { getStreamRegistry } from '../../lib/stream-registry';
import { stopMemoryService } from '../../lib/memory/service';
import { useMessageQueue } from '../../hooks/useMessageQueue';
import { useMessageQueueDrain } from '../../hooks/useMessageQueueDrain';
import {
  clearQueue, findQueuedMessage, getQueueEdit, getQueueWithdrawalIntent,
  isQueueItemSending, peekMessage, setQueueSending,
} from '../../lib/message-queue';
import { clearSnapshot, getSnapshot, isQueuedStreamActive, startStream } from '../../lib/stream-session-manager';
import { translate } from '../../i18n';
import { getChatErrorPresentation } from '../../lib/chat-error-display';
import { getStreamErrorContent } from '../../lib/stream-error-content';
import { tryDrainNow } from '../../lib/queue-drainer';
import { readAttachmentMarker } from '../../lib/message-attachments';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function sseAnswer(text = '完成'): Response {
  const chunk = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
    choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] };
  const end = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(end)}\n\ndata: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

function chatReq(sessionId: string, content: string, extra: Record<string, unknown> = {}): NextRequest {
  return new NextRequest('http://localhost/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      session_id: sessionId, content, model: 'test-model',
      clientMessageId: 'temp-' + crypto.randomUUID(),
      ...extra,
    }),
  });
}

function steerReq(sessionId: string, body: Record<string, unknown>): NextRequest {
  return new NextRequest('http://localhost/api/chat/steer', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, ...body }),
  });
}

async function waitCollect(sessionId: string): Promise<void> {
  const pending = getPendingCollect(sessionId);
  if (pending) await pending;
}

async function waitUntil(predicate: () => boolean, message: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(message);
}

async function flushMicrotasks(): Promise<void> {
  await new Promise<void>(resolve => setImmediate(resolve));
  await new Promise<void>(resolve => setImmediate(resolve));
}

function makeCwd(label: string): string {
  return fs.mkdtempSync(path.join(process.env.ZERONE_DATA_DIR!, `r12-${label}-`));
}

async function makeSessionIn(cwd: string, providerId?: string, model = 'test-model'): Promise<{ id: string; providerId: string }> {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const pid = providerId ?? createProvider({
    name: 'r12-' + crypto.randomUUID(), protocol: 'openai',
    api_key: 'test-only', base_url: 'https://r12.invalid/v1',
  }).id;
  const { id } = createSession('r12', model, undefined, cwd);
  db.prepare(`UPDATE chat_sessions SET provider_id=?, model=?, working_directory=?, sdk_cwd=?, agent_id=?,
    permission_profile='full_access' WHERE id=?`).run(pid, model, cwd, cwd, '', id);
  return { id, providerId: pid };
}

function attachmentFile(id: string, name: string, content: string): Record<string, unknown> {
  return { id, name, type: 'text/plain', size: content.length, data: Buffer.from(content).toString('base64') };
}

test.after(async () => {
  getStreamRegistry().dispose();
  await stopMemoryService();
  closeDb();
});

test('#247 two same-name attachments stage uniquely, promote distinct bytes, and retry deduplicates one generation', { timeout: 120_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const db = getDb();
  const cwd = makeCwd('247-same');
  const { id } = await makeSessionIn(cwd);
  const uploadDir = path.join(cwd, '.zerone-uploads');
  const stagingParent = path.join(cwd, '.zerone-upload-staging');
  let modelCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => { modelCalls++; return sseAnswer('同一毫秒同名完成'); });

  const itemId = 'q-same-' + crypto.randomUUID().slice(0, 8);
  const files = [
    attachmentFile('same-a', 'demo.txt', 'ALPHA unique bytes'),
    attachmentFile('same-b', 'demo.txt', 'BETA different bytes'),
  ];
  // Force the old millisecond staging collision deterministically.
  const originalNow = Date.now;
  const fixedNow = originalNow();
  let response: Response;
  try {
    Date.now = () => fixedNow;
    response = await chatPOST(chatReq(id, '两份同名 demo', { queueItemId: itemId, files }));
  } finally {
    Date.now = originalNow;
  }
  assert.equal(response.status, 200, await response.clone().text());
  await waitCollect(id);
  assert.equal(modelCalls, 1);
  assert.equal(fs.existsSync(stagingParent), false, 'no staging residue');
  const promoted = fs.readdirSync(uploadDir).sort();
  assert.equal(promoted.length, 2, JSON.stringify(promoted));
  assert.ok(promoted.every(name => name.endsWith('-demo.txt')), JSON.stringify(promoted));
  assert.deepEqual(
    promoted.map(name => fs.readFileSync(path.join(uploadDir, name), 'utf8')).sort(),
    ['ALPHA unique bytes', 'BETA different bytes'],
  );
  const delivered = db.prepare(`SELECT state, delivered_generation_id FROM session_pending_steers
    WHERE session_id=? AND item_id=?`).get(id, itemId) as { state: string; delivered_generation_id: string };
  assert.equal(delivered.state, 'delivered');
  const generationId = delivered.delivered_generation_id;

  const retry = await chatPOST(chatReq(id, '两份同名 demo retry', {
    queueItemId: itemId,
    clientMessageId: 'temp-' + crypto.randomUUID(),
    files: [attachmentFile('retry-file', 'demo.txt', 'SHOULD NOT BE WRITTEN')],
  }));
  const retryBody = await retry.json() as Record<string, unknown>;
  assert.equal(retry.status, 200, JSON.stringify(retryBody));
  assert.equal(retryBody.duplicate, true);
  assert.equal(retryBody.alreadyDelivered, true);
  assert.equal(retryBody.generationId, generationId);
  assert.equal(modelCalls, 1, 'duplicate retry never runs another generation');
  assert.equal(fs.readdirSync(uploadDir).length, 2, 'duplicate retry writes no uploads');
  clearSnapshot(id);
  t.mock.restoreAll();
});

test('#247 unavailable upload directory fails before delivery, keeps pending Q/config, then recovery delivers once', { timeout: 120_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const db = getDb();
  const cwd = makeCwd('247-dir');
  const providerB = createProvider({
    name: 'r12-q-' + crypto.randomUUID(), protocol: 'openai',
    api_key: 'test-only', base_url: 'https://r12-q.invalid/v1',
  });
  const { id, providerId: providerA } = await makeSessionIn(cwd, undefined, 'model-a');
  const uploadDir = path.join(cwd, '.zerone-uploads');
  const stagingParent = path.join(cwd, '.zerone-upload-staging');
  fs.writeFileSync(uploadDir, 'blocked upload directory');
  const sessionBeforeFail = db.prepare('SELECT model, provider_id, title FROM chat_sessions WHERE id=?')
    .get(id) as { model: string; provider_id: string; title: string };
  let modelCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => { modelCalls++; return sseAnswer('恢复后完成'); });

  const itemId = 'q-blocked-' + crypto.randomUUID().slice(0, 8);
  const claims = new ContinueClaimStore(db);
  assert.equal(claims.acceptPendingSteer(id, itemId, null), true);
  const extra = {
    queueItemId: itemId,
    provider_id: providerB.id,
    model: 'model-b',
    files: [attachmentFile('blocked-file', 'demo.txt', 'RECOVERABLE BYTES')],
  };
  const storageLog = t.mock.method(console, 'error', () => {});
  const failed = await chatPOST(chatReq(id, '附件目录故障', extra));
  const failedBody = await failed.json() as Record<string, unknown>;
  assert.ok(storageLog.mock.calls.some(call => call.arguments.some(arg => String(arg).includes(uploadDir))),
    'original filesystem path remains in local server diagnostics');
  storageLog.mock.restore();
  assert.equal(failed.status, 500, JSON.stringify(failedBody));
  assert.equal(failedBody.code, 'ATTACHMENT_STORAGE_FAILED');
  assert.equal(failedBody.started, false);
  assert.equal(failedBody.retryable, true);
  assert.ok(!String(failedBody.error).includes(uploadDir), 'client error response does not expose local directory');
  assert.equal(modelCalls, 0);
  assert.equal(claims.getPendingSteer(id, itemId)?.state, 'pending', 'failed storage keeps steer pending');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stream_generations WHERE session_id=?').pluck().get(id), 0);
  const sessionAfterFail = db.prepare('SELECT model, provider_id, title FROM chat_sessions WHERE id=?')
    .get(id) as { model: string; provider_id: string; title: string };
  assert.equal(sessionAfterFail.model, sessionBeforeFail.model);
  assert.equal(sessionAfterFail.provider_id, providerA);
  assert.equal(sessionAfterFail.title, sessionBeforeFail.title);
  assert.equal(fs.existsSync(stagingParent), false, 'staging cleaned after official dir failure');
  assert.equal(fs.statSync(uploadDir).isFile(), true, 'blocked path untouched');

  fs.rmSync(uploadDir, { force: true });
  const recovered = await chatPOST(chatReq(id, '附件目录故障重试', {
    ...extra,
    clientMessageId: 'temp-' + crypto.randomUUID(),
  }));
  const recoveredBody = await recovered.json() as Record<string, unknown>;
  assert.equal(recovered.status, 200, JSON.stringify(recoveredBody));
  assert.equal(recoveredBody.started, true);
  assert.notEqual(recoveredBody.duplicate, true);
  await waitCollect(id);
  assert.equal(modelCalls, 1);
  assert.equal(fs.existsSync(stagingParent), false);
  const recoveredFiles = fs.readdirSync(uploadDir);
  assert.equal(recoveredFiles.length, 1, JSON.stringify(recoveredFiles));
  assert.equal(fs.readFileSync(path.join(uploadDir, recoveredFiles[0]), 'utf8'), 'RECOVERABLE BYTES');
  const delivered = claims.getPendingSteer(id, itemId);
  assert.equal(delivered?.state, 'delivered');
  assert.ok(delivered?.delivered_generation_id);
  const sessionAfterSuccess = db.prepare('SELECT model, provider_id FROM chat_sessions WHERE id=?')
    .get(id) as { model: string; provider_id: string };
  assert.deepEqual(sessionAfterSuccess, { model: 'model-b', provider_id: providerB.id });

  const duplicate = await chatPOST(chatReq(id, '附件目录故障再次重试', {
    ...extra,
    clientMessageId: 'temp-' + crypto.randomUUID(),
  }));
  const duplicateBody = await duplicate.json() as Record<string, unknown>;
  assert.equal(duplicate.status, 200, JSON.stringify(duplicateBody));
  assert.equal(duplicateBody.duplicate, true);
  assert.equal(duplicateBody.generationId, delivered?.delivered_generation_id);
  assert.equal(modelCalls, 1);
  assert.equal(fs.readdirSync(uploadDir).length, 1);
  clearSnapshot(id);
  t.mock.restoreAll();
});

test('#247 React queue keeps failed Q across remount and only dequeues after recovered delivery', { timeout: 120_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const cwd = makeCwd('247-react');
  const { id } = await makeSessionIn(cwd);
  const uploadDir = path.join(cwd, '.zerone-uploads');
  fs.writeFileSync(uploadDir, 'blocked for reactor');
  let attempts = 0;
  let modelCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    if (String(url).includes('/stream-status')) return Response.json({ active: false, dbActive: false });
    modelCalls++;
    return sseAnswer('队列恢复完成');
  });
  const send = async (
    content: string,
    files?: Array<{ id: string; name: string; type: string; data?: string; size?: number }>,
    _append?: string, _blocks?: string, _skill?: unknown, queueItemId?: string,
  ): Promise<boolean> => {
    const response = await chatPOST(chatReq(id, content, {
      queueItemId,
      ...(files?.length ? { files } : {}),
    }));
    attempts++;
    return response.ok;
  };
  let hook!: ReturnType<typeof useMessageQueue>;
  function Probe() {
    const api = useMessageQueue(id);
    useMessageQueueDrain(id, send);
    useEffect(() => { hook = api; });
    return null;
  }
  let root!: ReactTestRenderer;
  await act(async () => { root = create(createElement(Probe)); });
  try {
    let itemId = '';
    await act(async () => {
      itemId = hook.enqueue({
        content: '队列附件故障',
        files: [{ id: 'queue-file', name: 'demo.txt', type: 'text/plain', data: Buffer.from('QUEUE BYTES').toString('base64'), size: 11 }],
      });
    });
    tryDrainNow(id);
    await waitUntil(() => attempts >= 1 && !isQueueItemSending(itemId), 'first attachment failure settled');
    assert.ok(findQueuedMessage(id, itemId), 'failed Q retained in queue');
    assert.equal(modelCalls, 0);
    assert.equal(fs.existsSync(uploadDir) && fs.statSync(uploadDir).isFile(), true);
    assert.equal(fs.existsSync(path.join(cwd, '.zerone-upload-staging')), false);

    await act(async () => { root.unmount(); });
    const attemptsBeforeRemount = attempts;
    await act(async () => { root = create(createElement(Probe)); });
    tryDrainNow(id);
    await waitUntil(() => attempts > attemptsBeforeRemount && !isQueueItemSending(itemId), 'remounted failed retry settled');
    assert.ok(findQueuedMessage(id, itemId), 'remount retry failure must not clear Q');
    assert.equal(peekMessage(id)?.id, itemId);
    assert.equal(modelCalls, 0);

    fs.rmSync(uploadDir, { force: true });
    tryDrainNow(id);
    await waitUntil(() => !findQueuedMessage(id, itemId), 'recovered retry delivers and dequeues once');
    await waitCollect(id);
    assert.equal(modelCalls, 1);
    const files = fs.readdirSync(uploadDir);
    assert.equal(files.length, 1, JSON.stringify(files));
    assert.equal(fs.readFileSync(path.join(uploadDir, files[0]), 'utf8'), 'QUEUE BYTES');
    assert.equal((getDb().prepare(`SELECT state FROM session_pending_steers
      WHERE session_id=? AND item_id=?`).get(id, itemId) as { state: string }).state, 'delivered');
  } finally {
    await act(async () => { root?.unmount(); });
    clearQueue(id);
    clearSnapshot(id);
    t.mock.restoreAll();
  }
});

test('#249 ordinary queue delivery is recorded atomically and cancel reports delivered after start/completion; pre-registration cancel stays 409', { timeout: 120_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: steerPOST } = await import('../../app/api/chat/steer/route');
  const db = getDb();
  const cwd = makeCwd('249-server');
  const { id } = await makeSessionIn(cwd);
  const modelGate = Promise.withResolvers<void>();
  let modelCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    modelCalls++;
    await modelGate.promise;
    return sseAnswer('普通 Q 完成');
  });

  const itemId = 'q-ordinary-' + crypto.randomUUID().slice(0, 8);
  const started = await chatPOST(chatReq(id, '普通队列任务', { queueItemId: itemId }));
  assert.equal(started.status, 200, await started.clone().text());
  await waitUntil(() => modelCalls >= 1, 'ordinary Q model request started');
  const generationId = db.prepare(`SELECT g.generation_id FROM stream_generations g
    JOIN stream_session_revisions r ON r.session_id=g.session_id AND r.active_generation_id=g.generation_id
    WHERE g.session_id=?`).pluck().get(id) as string;
  const cancelRunning = await steerPOST(steerReq(id, { itemId, cancel: true }));
  assert.equal(cancelRunning.status, 200);
  assert.equal(cancelRunning.headers.get('x-steer-item-state'), 'delivered');
  assert.deepEqual(await cancelRunning.json(), { pending: false });
  const deliveredRow = db.prepare(`SELECT state, delivered_generation_id FROM session_pending_steers
    WHERE session_id=? AND item_id=?`).get(id, itemId) as { state: string; delivered_generation_id: string };
  assert.equal(deliveredRow.state, 'delivered');
  assert.equal(deliveredRow.delivered_generation_id, generationId);
  const runningGen = db.prepare(`SELECT state, interrupted_at FROM stream_generations
    WHERE session_id=? AND generation_id=?`).get(id, generationId) as { state: string; interrupted_at: number | null };
  assert.equal(runningGen.state, 'running');
  assert.equal(runningGen.interrupted_at, null);

  modelGate.resolve();
  await waitCollect(id);
  assert.equal(modelCalls, 1);
  const cancelCompleted = await steerPOST(steerReq(id, { itemId, cancel: true }));
  assert.equal(cancelCompleted.status, 200);
  assert.equal(cancelCompleted.headers.get('x-steer-item-state'), 'delivered');
  assert.deepEqual(await cancelCompleted.json(), { pending: false });
  assert.equal(modelCalls, 1, 'completed cancel never re-runs Q');

  const preId = 'q-pre-' + crypto.randomUUID().slice(0, 8);
  const preCancel = await steerPOST(steerReq(id, { itemId: preId, cancel: true }));
  assert.equal(preCancel.status, 200);
  assert.equal(preCancel.headers.get('x-steer-item-state'), 'withdrawn');
  assert.deepEqual(await preCancel.json(), { pending: false });
  const beforeLateCalls = modelCalls;
  const late = await chatPOST(chatReq(id, '登记前撤回迟到', {
    queueItemId: preId,
    files: [attachmentFile('late-file', 'late.txt', 'MUST NOT WRITE')],
  }));
  const lateBody = await late.json() as Record<string, unknown>;
  assert.equal(late.status, 409, JSON.stringify(lateBody));
  assert.equal(lateBody.code, 'STEER_WITHDRAWN');
  assert.equal(lateBody.started, false);
  assert.equal(modelCalls, beforeLateCalls);
  assert.equal(fs.existsSync(path.join(cwd, '.zerone-uploads')), false);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stream_generations WHERE session_id=?').pluck().get(id), 1);
  clearSnapshot(id);
  t.mock.restoreAll();
});

test('#249/#253 client keeps local stream on delivered cancel and only accepts explicit withdrawal states', { timeout: 120_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: steerPOST } = await import('../../app/api/chat/steer/route');
  const cwd = makeCwd('249-client');
  const { id, providerId } = await makeSessionIn(cwd);
  const modelGate = Promise.withResolvers<void>();
  const chatResponseGate = Promise.withResolvers<void>();
  let modelCalls = 0;
  let cancelRequests = 0;
  t.mock.method(globalThis, 'fetch', async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/stream-status')) return Response.json({ active: false, dbActive: false });
    const body = String(init?.body ?? '{}');
    if (u === '/api/chat/steer') {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      if (parsed.cancel === true) cancelRequests++;
      return steerPOST(new NextRequest('http://localhost/api/chat/steer', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body,
      }));
    }
    if (u === '/api/chat') {
      const response = await chatPOST(new NextRequest('http://localhost/api/chat', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body,
      }));
      await chatResponseGate.promise;
      return response;
    }
    modelCalls++;
    await modelGate.promise;
    return sseAnswer('界面流保留完成');
  });

  let hook!: ReturnType<typeof useMessageQueue>;
  function Probe() {
    const api = useMessageQueue(id);
    useEffect(() => { hook = api; });
    return null;
  }
  let root!: ReactTestRenderer;
  await act(async () => { root = create(createElement(Probe)); });
  let itemId = '';
  let streamTask: Promise<boolean> | undefined;
  try {
    await act(async () => {
      itemId = hook.enqueue({ content: '普通已启动取消' });
      streamTask = startStream({
        sessionId: id, queueItemId: itemId, clientMessageId: 'temp-' + crypto.randomUUID(),
        content: '普通已启动取消', mode: 'code', model: 'test-model', providerId,
      });
    });
    await waitUntil(() => modelCalls >= 1, 'ordinary Q server registration/model wait');
    assert.ok(isQueuedStreamActive(id, itemId), 'local stream active before cancel');
    await act(async () => { hook.cancelMessage(itemId); });
    await waitUntil(() => !findQueuedMessage(id, itemId), 'delivered cancel clears queue entry');
    const cancelState = getDb().prepare(`SELECT state FROM session_pending_steers
      WHERE session_id=? AND item_id=?`).get(id, itemId) as { state: string };
    assert.equal(cancelState.state, 'delivered');
    assert.ok(isQueuedStreamActive(id, itemId), 'delivered cancel must retain local stream');
    assert.equal(getQueueWithdrawalIntent(id, itemId), undefined);
    assert.equal(cancelRequests, 1);
    chatResponseGate.resolve();
    await streamTask;
    modelGate.resolve();
    await waitCollect(id);
    assert.equal(modelCalls, 1);
    clearSnapshot(id);
  } finally {
    await act(async () => { root?.unmount(); });
    clearQueue(id);
    clearSnapshot(id);
  }

  // Ambiguous 200 bodies (truncated JSON or {}) must retain the item for retry;
  // only explicit states or legacy {pending:false} confirm withdrawal.
  const ambiguousId = 'q-ambiguous-' + crypto.randomUUID().slice(0, 8);
  const responses: Response[] = [
    new Response('{"pending":', { status: 200, headers: { 'content-type': 'application/json' } }),
    Response.json({}),
    Response.json({ pending: false, withdrawn: false }),
    Response.json({ pending: false, itemState: 'pending' }),
    Response.json({ pending: false }),
  ];
  let steerRequests = 0;
  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (body.cancel !== true) return Response.json({ pending: true });
    steerRequests++;
    return responses.shift()!;
  });
  let hook2!: ReturnType<typeof useMessageQueue>;
  function Probe2() {
    const api = useMessageQueue(id);
    useEffect(() => { hook2 = api; });
    return null;
  }
  await act(async () => { root = create(createElement(Probe2)); });
  try {
    let qid = '';
    await act(async () => {
      qid = hook2.enqueue({ content: '模糊撤回响应', files: [{ id: 'f', name: 'F.txt', type: 'text/plain', data: 'QQ==', size: 1 }] });
      await hook2.steerQueuedMessage(qid);
    });
    await act(async () => { hook2.cancelMessage(qid); });
    await flushMicrotasks();
    assert.ok(findQueuedMessage(id, qid), 'truncated JSON is not confirmation');
    assert.equal(getQueueWithdrawalIntent(id, qid), 'cancel');
    assert.equal(getQueueEdit(id), undefined);

    await act(async () => { hook2.cancelMessage(qid); });
    await flushMicrotasks();
    assert.ok(findQueuedMessage(id, qid), '{} is not confirmation');

    for (const body of ['pending:false+withdrawn:false', 'pending:false+itemState:pending']) {
      await act(async () => { hook2.cancelMessage(qid); });
      await flushMicrotasks();
      assert.ok(findQueuedMessage(id, qid), body + ' is not withdrawal confirmation');
      assert.equal(getQueueWithdrawalIntent(id, qid), 'cancel', body + ' keeps retry intent');
      assert.equal(getQueueEdit(id), undefined, body + ' does not open edit draft');
    }

    await act(async () => { hook2.cancelMessage(qid); });
    await waitUntil(() => !findQueuedMessage(id, qid), 'legacy pending:false confirms withdrawal');
    assert.equal(steerRequests, 5);
  } finally {
    await act(async () => { root?.unmount(); });
    clearQueue(id);
    clearSnapshot(id);
  }
  t.mock.restoreAll();
  void ambiguousId;
});

test('#249/#253 ordinary stream preserved across deferred start receipt; completed cancel returns delivered', { timeout: 120_000 }, async t => {
  // Covered above with deferred /chat response; this control checks the
  // server returns delivered when the caller waits for completion first.
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: steerPOST } = await import('../../app/api/chat/steer/route');
  const cwd = makeCwd('249-completed');
  const { id } = await makeSessionIn(cwd);
  let modelCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => { modelCalls++; return sseAnswer('已执行完成'); });
  const itemId = 'q-completed-' + crypto.randomUUID().slice(0, 8);
  const started = await chatPOST(chatReq(id, '先完成再取消', { queueItemId: itemId }));
  assert.equal(started.status, 200, await started.clone().text());
  await waitCollect(id);
  assert.equal(modelCalls, 1);
  const cancel = await steerPOST(steerReq(id, { itemId, cancel: true }));
  assert.equal(cancel.status, 200);
  assert.equal(cancel.headers.get('x-steer-item-state'), 'delivered');
  assert.deepEqual(await cancel.json(), { pending: false });
  assert.equal(modelCalls, 1);
  clearSnapshot(id);
  t.mock.restoreAll();
});

test('#251 editing reserves the session edit slot, leaves later items untouched, and never drops text/attachments when draft creation fails', { timeout: 120_000 }, async t => {
  const { id } = await makeSessionIn(process.env.ZERONE_DATA_DIR!);
  let hook!: ReturnType<typeof useMessageQueue>;
  function Probe() {
    const api = useMessageQueue(id);
    useEffect(() => { hook = api; });
    return null;
  }
  let root!: ReactTestRenderer;
  await act(async () => { root = create(createElement(Probe)); });
  try {
    for (const secondSteered of [false, true]) {
      const held: Array<{ itemId: string; resolve: (response: Response) => void }> = [];
      t.mock.restoreAll();
      t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { cancel?: boolean; itemId?: string };
        if (!body.cancel) return Response.json({ pending: true });
        return new Promise<Response>(resolve => held.push({ itemId: body.itemId ?? '', resolve }));
      });
      let q1 = '';
      let q2 = '';
      await act(async () => {
        q1 = hook.enqueue({
          content: 'Q1 text ' + String(secondSteered),
          files: [{ id: 'f0', name: 'F0.txt', type: 'text/plain', data: Buffer.from('F0 content').toString('base64'), size: 10 }],
        });
        q2 = hook.enqueue({
          content: 'Q2 text ' + String(secondSteered),
          files: [{ id: 'f1', name: 'F1.txt', type: 'text/plain', data: Buffer.from('F1 content').toString('base64'), size: 10 }],
        });
        await hook.steerQueuedMessage(q1);
        if (secondSteered) await hook.steerQueuedMessage(q2);
      });
      await act(async () => { hook.editMessage(q1); });
      await flushMicrotasks();
      assert.equal(held.length, 1, 'first edit sends one withdrawal');
      assert.equal(held[0].itemId, q1);
      await act(async () => { hook.editMessage(q2); });
      await flushMicrotasks();
      assert.equal(held.length, 1, 'second edit must not send while edit slot is reserved');
      assert.ok(findQueuedMessage(id, q2), 'Q2 stays untouched in queue');
      assert.equal(findQueuedMessage(id, q2)?.content, 'Q2 text ' + String(secondSteered));
      assert.equal(findQueuedMessage(id, q2)?.files?.[0]?.name, 'F1.txt');
      assert.equal(getQueueWithdrawalIntent(id, q2), undefined);
      assert.equal(getQueueEdit(id), undefined);

      await act(async () => {
        held[0].resolve(new Response(JSON.stringify({ pending: false }), {
          status: 200, headers: { 'content-type': 'application/json', 'x-steer-item-state': 'withdrawn' },
        }));
      });
      await waitUntil(() => getQueueEdit(id)?.content === 'Q1 text ' + String(secondSteered), 'Q1 draft restored');
      assert.equal(findQueuedMessage(id, q1), undefined);
      assert.equal(getQueueEdit(id)?.files?.[0]?.name, 'F0.txt');
      assert.ok(findQueuedMessage(id, q2), 'Q2 still present after Q1 withdrawal confirms');
      assert.equal(getQueueEdit(id)?.files?.[0]?.data, Buffer.from('F0 content').toString('base64'));
      getQueueEdit(id)!.consume();

      await act(async () => { hook.editMessage(q2); });
      if (secondSteered) {
        await flushMicrotasks();
        assert.equal(held.length, 2, 'Q2 withdrawal starts after Q1 draft released slot');
        await act(async () => {
          held[1].resolve(new Response(JSON.stringify({ pending: false }), {
            status: 200, headers: { 'content-type': 'application/json', 'x-steer-item-state': 'withdrawn' },
          }));
        });
      }
      await waitUntil(() => getQueueEdit(id)?.content === 'Q2 text ' + String(secondSteered), 'Q2 draft restored');
      assert.equal(getQueueEdit(id)?.files?.[0]?.name, 'F1.txt');
      assert.equal(getQueueEdit(id)?.files?.[0]?.data, Buffer.from('F1 content').toString('base64'));
      getQueueEdit(id)!.consume();
      clearQueue(id);
    }

    // If draft creation cannot proceed when confirmation arrives, keep the
    // recoverable item in the queue instead of silently deleting it.
    let heldRetain: Array<{ resolve: (response: Response) => void }> = [];
    t.mock.restoreAll();
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { cancel?: boolean };
      if (!body.cancel) return Response.json({ pending: true });
      return new Promise<Response>(resolve => heldRetain.push({ resolve }));
    });
    let retainId = '';
    await act(async () => {
      retainId = hook.enqueue({
        content: 'Q retain text',
        files: [{ id: 'fr', name: 'FR.txt', type: 'text/plain', data: Buffer.from('RETAIN BYTES').toString('base64'), size: 12 }],
      });
      await hook.steerQueuedMessage(retainId);
    });
    await act(async () => { hook.editMessage(retainId); });
    await flushMicrotasks();
    assert.equal(heldRetain.length, 1);
    setQueueSending(retainId, true);
    await act(async () => {
      heldRetain[0].resolve(new Response(JSON.stringify({ pending: false }), {
        status: 200, headers: { 'content-type': 'application/json', 'x-steer-item-state': 'withdrawn' },
      }));
    });
    await waitUntil(() => heldRetain.length === 1 && getQueueEdit(id) === undefined, 'failed draft settles');
    await flushMicrotasks();
    assert.equal(getQueueWithdrawalIntent(id, retainId), 'edit', 'retained item stays blocked from auto-dispatch');
    assert.equal(getQueueEdit(id), undefined);
    const retained = findQueuedMessage(id, retainId);
    assert.ok(retained, 'queue item retained when draft cannot open');
    assert.equal(retained?.content, 'Q retain text');
    assert.equal(retained?.files?.[0]?.name, 'FR.txt');
    assert.equal(retained?.files?.[0]?.data, Buffer.from('RETAIN BYTES').toString('base64'));
    setQueueSending(retainId, false);
    // Retrying edit after the slot is free recovers the same content/attachment into a draft.
    heldRetain = [];
    await act(async () => { hook.editMessage(retainId); });
    await flushMicrotasks();
    assert.equal(heldRetain.length, 1);
    await act(async () => {
      heldRetain[0].resolve(new Response(JSON.stringify({ pending: false }), {
        status: 200, headers: { 'content-type': 'application/json', 'x-steer-item-state': 'withdrawn' },
      }));
    });
    await waitUntil(() => getQueueEdit(id)?.content === 'Q retain text', 'retained item recovers into draft');
    assert.equal(getQueueEdit(id)?.files?.[0]?.name, 'FR.txt');
    getQueueEdit(id)!.consume();
  } finally {
    await act(async () => { root?.unmount(); });
    clearQueue(id);
    clearSnapshot(id);
    t.mock.restoreAll();
  }
});


test('#247 case-variant filenames on case-insensitive volumes keep distinct bytes at one millisecond via /chat + /steer', { timeout: 120_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: steerPOST } = await import('../../app/api/chat/steer/route');
  const db = getDb();
  const cwd = makeCwd('247-case-variant');
  const { id } = await makeSessionIn(cwd);
  const itemId = 'q-case-' + crypto.randomUUID().slice(0, 8);
  let modelCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => { modelCalls++; return sseAnswer('大小写变体完成'); });
  const originalNow = Date.now;
  const fixedNow = originalNow();
  let response: Response;
  try {
    Date.now = () => fixedNow;
    response = await chatPOST(chatReq(id, '同一毫秒大小写变体', {
      queueItemId: itemId,
      files: [
        attachmentFile('case-lower', 'demo.txt', 'HELLO1'),
        attachmentFile('case-upper', 'Demo.txt', 'HELLO_TWO'),
      ],
    }));
  } finally {
    Date.now = originalNow;
  }
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.started, true);
  const steerCancel = await steerPOST(steerReq(id, { itemId, cancel: true }));
  assert.equal(steerCancel.status, 200);
  assert.equal(steerCancel.headers.get('x-steer-item-state'), 'delivered');
  await waitCollect(id);
  assert.equal(modelCalls, 1);

  const uploadDir = path.join(cwd, '.zerone-uploads');
  const names = fs.readdirSync(uploadDir);
  assert.equal(names.length, 2, JSON.stringify(names));
  assert.ok(names.every(name => name.startsWith(`${fixedNow}-`)), 'both promoted in the same fixed millisecond');
  assert.equal(new Set(names.map(name => name.toLowerCase())).size, 2,
    'final filenames differ beyond letter case, so case-insensitive volumes cannot alias them');
  const contents = names.map(name => fs.readFileSync(path.join(uploadDir, name), 'utf8')).sort();
  assert.deepEqual(contents, ['HELLO1', 'HELLO_TWO']);
  assert.equal(fs.existsSync(path.join(cwd, '.zerone-upload-staging')), false);
  const row = db.prepare(`SELECT state FROM session_pending_steers WHERE session_id=? AND item_id=?`)
    .get(id, itemId) as { state: string };
  assert.equal(row.state, 'delivered');
  clearSnapshot(id);
  t.mock.restoreAll();
});

test('#247 exclusive promotion retries EEXIST with a fresh unique path without overwriting', { timeout: 120_000 }, async t => {
  const { processFileAttachments, commitStagedAttachments } = await import('../../app/api/chat/_file-attachments');
  const cwd = makeCwd('247-excl-retry');
  const { id } = await makeSessionIn(cwd);
  const session = getDb().prepare('SELECT * FROM chat_sessions WHERE id=?').get(id) as Parameters<typeof processFileAttachments>[3];
  const processed = processFileAttachments('独占重试', undefined, [
    attachmentFile('retry-a', 'demo.txt', 'FIRST_BYTES'),
    attachmentFile('retry-b', 'Demo.txt', 'SECOND_BYTES'),
  ] as never, session, undefined, { stageUploads: true, deferTitleUpdate: true });

  const originalCopy = fs.copyFileSync.bind(fs);
  let collisionPath = '';
  let conflictCount = 0;
  t.mock.method(fs, 'copyFileSync', ((
    source: Parameters<typeof fs.copyFileSync>[0],
    destination: Parameters<typeof fs.copyFileSync>[1],
    mode?: number,
  ) => {
    if (conflictCount++ === 0) {
      collisionPath = String(destination);
      // Simulate an external writer winning the destination before our EXCL create.
      fs.writeFileSync(destination, 'EXTERNAL_COLLISION_SENTINEL');
      const error = new Error('EEXIST: file already exists') as NodeJS.ErrnoException;
      error.code = 'EEXIST';
      throw error;
    }
    originalCopy(source, destination, mode);
  }) as typeof fs.copyFileSync);

  const rollback = commitStagedAttachments(processed);
  const firstMeta = processed.fileMeta?.[0];
  const secondMeta = processed.fileMeta?.[1];
  assert.ok(firstMeta && secondMeta);
  const promotedPaths = [firstMeta.filePath, secondMeta.filePath];
  try {
    assert.equal(conflictCount, 3, 'one simulated collision then two exclusive successes');
    assert.ok(collisionPath, 'collision path recorded');
    assert.equal(fs.readFileSync(collisionPath, 'utf8'), 'EXTERNAL_COLLISION_SENTINEL',
      'pre-existing colliding destination is never overwritten or deleted');
    assert.notEqual(firstMeta.filePath, collisionPath, 'conflicting metadata path moves to retry destination');
    assert.equal(fs.readFileSync(firstMeta.filePath, 'utf8'), 'FIRST_BYTES');
    assert.equal(fs.readFileSync(secondMeta.filePath, 'utf8'), 'SECOND_BYTES');

    // Both attachment markers must be rebuilt from the post-promotion paths,
    // not the pre-promotion collision destination.
    const savedBlocks = JSON.parse(processed.savedContent) as Array<{ type: string; text?: string }>;
    const savedText = savedBlocks.find(block => block.type === 'text')?.text ?? '';
    const savedMarker = readAttachmentMarker(savedText);
    const promptMarker = readAttachmentMarker(processed.promptContent);
    assert.deepEqual(savedMarker?.files.map(file => file.filePath), [firstMeta.filePath, secondMeta.filePath]);
    assert.deepEqual(promptMarker?.files.map(file => file.filePath), [firstMeta.filePath, secondMeta.filePath]);
    assert.ok(!processed.savedContent.includes(collisionPath) && !processed.promptContent.includes(collisionPath));
  } finally {
    rollback();
    t.mock.restoreAll();
  }
  for (const promotedPath of promotedPaths) assert.equal(fs.existsSync(promotedPath), false, 'rollback removes promoted file');
  assert.equal(fs.readFileSync(collisionPath, 'utf8'), 'EXTERNAL_COLLISION_SENTINEL',
    'rollback never deletes external collision winner');
});

test('#265 ATTACHMENT_STORAGE_FAILED renders queue-aware Chinese/English copy and hides raw filesystem paths', async t => {
  const secretPath = '/private/diagnostic-only/.zerone-uploads';
  try {
    for (const queued of [true, false]) {
      const sessionId = `r12-attach-i18n-${queued ? 'q' : 'direct'}-${crypto.randomUUID().slice(0, 8)}`;
      t.mock.restoreAll();
      t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
        if (String(input) === '/api/chat') {
          return Response.json({ error: `ENOENT: no such directory, copyfile ${secretPath}`, code: 'ATTACHMENT_STORAGE_FAILED' }, { status: 500 });
        }
        return Response.json({ active: false, dbActive: false });
      });
      await startStream({
        sessionId,
        content: queued ? '带队列附件' : '直接附件',
        queueItemId: queued ? `q-att-${crypto.randomUUID().slice(0, 8)}` : undefined,
        clientMessageId: 'temp-' + crypto.randomUUID(),
        mode: 'code',
        model: 'test-model',
        providerId: 'p',
      } as Parameters<typeof startStream>[0]);
      const snapshot = getSnapshot(sessionId);
      assert.ok(snapshot);
      assert.equal(snapshot.errorCode, queued
        ? 'streamError.attachmentStorageFailedQueued'
        : 'streamError.attachmentStorageFailed');
      assert.equal(snapshot.errorParams, null);
      assert.equal(snapshot.error, null);
      const content = getStreamErrorContent(snapshot);
      assert.ok(content);
      const zh = getChatErrorPresentation(content, (key, values) => translate('zh', key, values));
      const en = getChatErrorPresentation(content, (key, values) => translate('en', key, values));
      assert.equal(zh.text, queued
        ? '附件保存失败，消息仍在队列中，请重试'
        : '附件保存失败，请重试');
      assert.equal(en.text, queued
        ? 'Attachment save failed. The message is still in the queue. Please retry.'
        : 'Attachment save failed. Please retry.');
      assert.ok(!zh.text.includes(secretPath) && !en.text.includes(secretPath));
      assert.ok(!zh.text.includes('发生错误'));
      if (queued) assert.ok(zh.text.includes('仍在队列中'));
      else assert.ok(!zh.text.includes('队列'));
      clearSnapshot(sessionId);
    }
  } finally {
    t.mock.restoreAll();
  }
});

test('#269/#273 real /chat EEXIST retry keeps fileMeta, markers, input recovery and SDK/provider prompt on final paths', { timeout: 120_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const db = getDb();
  const cwd = makeCwd('269-path-consistency');
  const { id } = await makeSessionIn(cwd);
  const uniquePrompt = 'CONFLICT_UNIQUE_PROMPT_269 ' + crypto.randomUUID().slice(0, 8);
  const bytes = 'NEW_FINAL_BYTES_269';
  const modelGate = Promise.withResolvers<void>();
  let providerBody = '';
  let recoveryAtRegistration: string | undefined;
  const registry = getStreamRegistry();
  const originalRegister = registry.register.bind(registry);
  t.mock.method(registry, 'register', (...args: Parameters<typeof registry.register>) => {
    const registered = originalRegister(...args);
    const row = db.prepare(`SELECT content FROM session_input_recovery
      WHERE app_session_id=? ORDER BY rowid DESC LIMIT 1`).get(id) as { content: string } | undefined;
    recoveryAtRegistration = row?.content;
    return registered;
  });
  t.mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
    const body = String(init?.body ?? '');
    if (body.includes(uniquePrompt)) {
      providerBody = body;
      await modelGate.promise;
    }
    return sseAnswer('路径一致性完成');
  });

  const originalCopy = fs.copyFileSync.bind(fs);
  let collisionPath = '';
  let conflicts = 0;
  t.mock.method(fs, 'copyFileSync', ((
    source: Parameters<typeof fs.copyFileSync>[0],
    destination: Parameters<typeof fs.copyFileSync>[1],
    mode?: number,
  ) => {
    if (conflicts++ === 0) {
      collisionPath = String(destination);
      fs.writeFileSync(destination, 'EXTERNAL_OLD_BYTES_269');
      const error = new Error('EEXIST: simulated external collision') as NodeJS.ErrnoException;
      error.code = 'EEXIST';
      throw error;
    }
    originalCopy(source, destination, mode);
  }) as typeof fs.copyFileSync);

  let finalPath = '';
  try {
    const started = await chatPOST(chatReq(id, uniquePrompt, {
      files: [attachmentFile('conflict-269', 'demo.txt', bytes)],
    }));
    assert.equal(started.status, 200, await started.clone().text());
    await waitUntil(() => providerBody.length > 0 && collisionPath.length > 0, 'provider prompt and collision path captured');

    // Captured synchronously at registry registration before SDK checkpoint
    // retires session_input_recovery into receipts.
    assert.ok(recoveryAtRegistration, 'session_input_recovery row registered');
    const blocks = JSON.parse(recoveryAtRegistration) as Array<{ type: string; text?: string }>;
    const savedMarker = readAttachmentMarker(blocks.find(block => block.type === 'text')?.text ?? '');
    finalPath = savedMarker?.files[0]?.filePath ?? '';
    assert.ok(finalPath, 'recovery marker has promoted path');
    assert.notEqual(finalPath, collisionPath, 'recovery marker uses retry path rather than EEXIST destination');
    assert.ok(!recoveryAtRegistration.includes(collisionPath), 'session_input_recovery has no stale collision path');
    assert.ok(providerBody.includes(finalPath), 'SDK/provider prompt uses final promoted path');
    assert.ok(!providerBody.includes(collisionPath), 'SDK/provider prompt has no stale collision path');
    assert.equal(fs.readFileSync(finalPath, 'utf8'), bytes);
    assert.equal(fs.readFileSync(collisionPath, 'utf8'), 'EXTERNAL_OLD_BYTES_269');
  } finally {
    modelGate.resolve();
  }
  await waitCollect(id);

  // The SDK transcript user message persisted from the turn must also carry
  // only the final path.
  const sdkUserRows = db.prepare(`SELECT message_json FROM sdk_message_records
    WHERE kind='message' AND message_json LIKE ?`).all(`%${uniquePrompt}%`) as Array<{ message_json: string }>;
  assert.ok(sdkUserRows.length > 0, 'SDK user message persisted');
  for (const row of sdkUserRows) {
    assert.ok(row.message_json.includes(finalPath), 'SDK user message uses final promoted path');
    assert.ok(!row.message_json.includes(collisionPath), 'SDK user message has no stale collision path');
  }
  clearSnapshot(id);
  t.mock.restoreAll();
});

test('#271 staging and official-dir storage failures return coded responses and path-free snapshot/runtime_error in both languages', { timeout: 120_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { GET: sessionGET } = await import('../../app/api/chat/sessions/[id]/route');
  try {
    for (const stage of ['staging', 'official'] as const) {
      for (const queued of [true, false]) {
        const label = `${stage}-${queued ? 'queued' : 'direct'}`;
        const cwd = makeCwd('271-' + label);
        const { id, providerId } = await makeSessionIn(cwd);
        const blocker = stage === 'staging'
          ? path.join(cwd, '.zerone-upload-staging')
          : path.join(cwd, '.zerone-uploads');
        fs.writeFileSync(blocker, 'block upload directory creation');

        const localError = t.mock.method(console, 'error', () => {});
        const failed = await chatPOST(chatReq(id, `故障 ${label}`, {
          ...(queued ? { queueItemId: 'q-storage-' + crypto.randomUUID().slice(0, 8) } : {}),
          files: [attachmentFile('storage-' + label, 'demo.txt', 'STORAGE FAILURE BYTES')],
        }));
        const failedBody = await failed.json() as Record<string, unknown>;
        assert.ok(localError.mock.calls.some(call => call.arguments.some(arg => String(arg).includes(cwd))),
          `${label}: raw filesystem error remains in local diagnostics`);
        localError.mock.restore();
        assert.equal(failed.status, 500, JSON.stringify(failedBody));
        assert.equal(failedBody.code, 'ATTACHMENT_STORAGE_FAILED');
        assert.equal(failedBody.started, false);
        assert.equal(failedBody.retryable, true);
        assert.equal(failedBody.error, 'Attachment storage failed');
        assert.ok(!JSON.stringify(failedBody).includes(cwd) && !JSON.stringify(failedBody).includes('ENOTDIR'));

        const detailResponse = await sessionGET(
          new NextRequest(`http://localhost/api/chat/sessions/${id}`),
          { params: Promise.resolve({ id }) },
        );
        const detail = await detailResponse.json() as { session: { runtime_error: string; runtime_status: string } };
        assert.equal(detailResponse.status, 200);
        assert.equal(detail.session.runtime_status, 'idle');
        assert.equal(detail.session.runtime_error, 'Attachment storage failed');
        assert.ok(!detail.session.runtime_error.includes(cwd) && !detail.session.runtime_error.includes('ENOTDIR'));

        // Feed the exact route failure response into the stream manager and
        // assert snapshot state plus Chinese/English rendering.
        t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
          if (String(input) === '/api/chat') {
            return Response.json({ error: failedBody.error, code: failedBody.code }, { status: 500 });
          }
          return Response.json({ active: false, dbActive: false });
        });
        await startStream({
          sessionId: id,
          content: `故障 ${label}`,
          queueItemId: queued ? `q-snap-${crypto.randomUUID().slice(0, 8)}` : undefined,
          clientMessageId: 'temp-' + crypto.randomUUID(),
          mode: 'code',
          model: 'test-model',
          providerId,
        } as Parameters<typeof startStream>[0]);
        const snapshot = getSnapshot(id);
        assert.ok(snapshot, `${label}: snapshot exists`);
        assert.equal(snapshot!.errorCode, queued
          ? 'streamError.attachmentStorageFailedQueued'
          : 'streamError.attachmentStorageFailed');
        assert.equal(snapshot!.errorParams, null);
        assert.equal(snapshot!.error, null);
        const content = getStreamErrorContent(snapshot);
        assert.ok(content);
        const zh = getChatErrorPresentation(content, (key, values) => translate('zh', key, values));
        const en = getChatErrorPresentation(content, (key, values) => translate('en', key, values));
        assert.equal(zh.text, queued
          ? '附件保存失败，消息仍在队列中，请重试'
          : '附件保存失败，请重试');
        assert.equal(en.text, queued
          ? 'Attachment save failed. The message is still in the queue. Please retry.'
          : 'Attachment save failed. Please retry.');
        for (const text of [zh.text, en.text, JSON.stringify(snapshot)]) {
          assert.ok(!text.includes(cwd) && !text.includes('ENOTDIR'), `${label}: no filesystem path/ENOTDIR leak`);
        }
        assert.ok(!zh.text.includes('发生错误'));
        clearSnapshot(id);
        t.mock.restoreAll();
      }
    }
  } finally {
    t.mock.restoreAll();
  }
});
