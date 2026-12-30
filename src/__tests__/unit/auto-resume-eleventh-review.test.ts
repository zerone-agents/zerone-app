import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { NextRequest } from 'next/server';
import {
  createSession, createProvider, closeDb, getDb, StreamGenerationStore,
  saveAgentConfigs, setSessionRuntimeStatus,
} from '../../lib/db';
import { ContinueClaimStore } from '../../lib/db/continue-claims';
import { getPendingCollect } from '../../lib/pending-collects';
import { getStreamRegistry } from '../../lib/stream-registry';
import { stopMemoryService } from '../../lib/memory/service';
import { useMessageQueue } from '../../hooks/useMessageQueue';
import {
  clearQueue, findQueuedMessage, getQueueEdit, getQueueWithdrawalIntent,
  peekMessage, setQueueSending,
} from '../../lib/message-queue';
import { registerSendFn, tryDrainNow, unregisterSendFn } from '../../lib/queue-drainer';
import { startStream, clearSnapshot } from '../../lib/stream-session-manager';
import { getZeroneSkillsDir } from '../../lib/skill-scanner';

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

function sseToolCall(name: string, args: Record<string, unknown>): Response {
  const chunk = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
    choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{
      index: 0, id: 'call_' + crypto.randomUUID(), type: 'function',
      function: { name, arguments: JSON.stringify(args) },
    }] }, finish_reason: null }] };
  const end = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
    choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] };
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

function continueReq(sessionId: string, parentGenerationId: string): NextRequest {
  return new NextRequest('http://localhost/api/chat/continue', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, expectedGenerationId: parentGenerationId }),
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
  const cwd = fs.mkdtempSync(path.join(process.env.ZERONE_DATA_DIR!, `r11-${label}-`));
  return cwd;
}

async function makeSessionIn(cwd: string, agentId = '', providerId?: string, model = 'test-model'): Promise<string> {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const pid = providerId ?? createProvider({
    name: 'r11-' + crypto.randomUUID(), protocol: 'openai',
    api_key: 'test-only', base_url: 'https://r11.invalid/v1',
  }).id;
  const { id } = createSession('r11', model, undefined, cwd);
  db.prepare(`UPDATE chat_sessions SET provider_id=?, model=?, working_directory=?, sdk_cwd=?, agent_id=?,
    permission_profile='full_access' WHERE id=?`).run(pid, model, cwd, cwd, agentId, id);
  return id;
}

async function makeInterruptedParent(cwd: string, providerId: string): Promise<{ sessionId: string; parentGenerationId: string }> {
  const { createAppSessionRuntime } = await import('../../lib/session-store/runtime');
  const { appendSessionMessage } = await import('../../lib/session-store/operations');
  const db = getDb();
  const sessionId = await makeSessionIn(cwd, '', providerId);
  const parentGenerationId = crypto.randomUUID();
  new StreamGenerationStore(db).registerStreamGeneration(sessionId, parentGenerationId, Date.now(), {
    clientMessageId: 'temp-' + crypto.randomUUID(), content: '原始指令 B',
  }, { originKind: 'interactive' });
  const runtime = await createAppSessionRuntime(sessionId, parentGenerationId);
  const sdkSessionId = runtime.agentOptions.sessionId!;
  const binding = { appSessionId: sessionId, sessionId: sdkSessionId, rootSessionId: sdkSessionId };
  try {
    await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator, binding,
      { role: 'user', content: '原始指令 B' }, true));
  } finally { await runtime.close(); }
  db.prepare(`UPDATE stream_generations SET interrupted_at=?, business_outcome='interrupted', continuable=1
    WHERE session_id=? AND generation_id=?`).run(Date.now(), sessionId, parentGenerationId);
  return { sessionId, parentGenerationId };
}

function writeSkill(dir: string, name: string, body: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'SKILL.md');
  fs.writeFileSync(file, `---\nname: ${name}\ndescription: ${name} description\n---\n${body}\n`);
  return file;
}

async function uninstallLocalViaRoute(name: string): Promise<void> {
  const { GET, DELETE } = await import('../../app/api/skills/[name]/route');
  const params = { params: Promise.resolve({ name }) };
  const preview = await GET(new NextRequest(`http://localhost/api/skills/${encodeURIComponent(name)}`), params);
  assert.equal(preview.status, 200, await preview.clone().text());
  const body = await preview.json() as { targetId: string; kind: string };
  assert.equal(body.kind, 'local');
  const deleted = await DELETE(new NextRequest(
    `http://localhost/api/skills/${encodeURIComponent(name)}?targetId=${encodeURIComponent(body.targetId)}`,
    { method: 'DELETE' },
  ), params);
  assert.equal(deleted.status, 200, await deleted.clone().text());
}

test.after(async () => {
  getStreamRegistry().dispose();
  await stopMemoryService();
  closeDb();
});

test('#218/#236 in-flight steer receipt: immediate withdrawal blocks late /chat across response orders, and item is retained on failure until retry', { timeout: 120_000 }, async t => {
  const { POST: steerPOST } = await import('../../app/api/chat/steer/route');
  const { POST: chatPOST } = await import('../../app/api/chat/route');

  for (const order of ['steer-receipt-after-chat', 'steer-network-error-after-withdraw'] as const) {
    const cwd = makeCwd('218-inflight');
    const id = await makeSessionIn(cwd);
    setSessionRuntimeStatus(id, 'running');
    let hook!: ReturnType<typeof useMessageQueue>;
    function Probe() {
      const api = useMessageQueue(id);
      useEffect(() => { hook = api; });
      return null;
    }
    let root!: ReactTestRenderer;
    await act(async () => { root = create(createElement(Probe)); });

    const steerResponseGate = Promise.withResolvers<void>();
    const chatReleaseGate = Promise.withResolvers<void>();
    let chatArrivedResolve!: () => void;
    const chatArrived = new Promise<void>(resolve => { chatArrivedResolve = resolve; });
    let cancelRequests = 0;
    const chatResponses: Array<{ status: number; body: Record<string, unknown> }> = [];
    let modelCalls = 0;
    t.mock.method(globalThis, 'fetch', async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (u === '/api/chat/steer') {
        const isCancel = body.cancel === true;
        if (isCancel) cancelRequests++;
        const response = await steerPOST(steerReq(id, body));
        if (!isCancel) {
          await steerResponseGate.promise;
          if (order === 'steer-network-error-after-withdraw') throw new TypeError('steer response lost after commit');
        }
        return response;
      }
      if (u === '/api/chat') {
        chatArrivedResolve();
        // Simulate a request already handed to the network: ignoring local abort.
        await chatReleaseGate.promise;
        const res = await chatPOST(new NextRequest('http://localhost/api/chat', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        }));
        chatResponses.push({ status: res.status, body: await res.clone().json() });
        return res;
      }
      modelCalls++;
      return sseAnswer('不应执行');
    });

    let itemId = '';
    let steerTask: Promise<void> | undefined;
    await act(async () => {
      itemId = hook.enqueue({ content: '插入写文件' });
      steerTask = hook.steerQueuedMessage(itemId);
    });
    await waitUntil(() => (getDb().prepare('SELECT state FROM session_pending_steers WHERE session_id=? AND item_id=?')
      .get(id, itemId) as { state: string } | undefined)?.state === 'pending', 'steer persisted pending');
    assert.equal(cancelRequests, 0);

    // Old stream ended; Q /chat starts and its network delivery is held while /steer receipt is still pending.
    let localSend: Promise<boolean> | undefined;
    await act(async () => {
      localSend = startStream({
        sessionId: id, queueItemId: itemId, content: '插入写文件',
        userPromptAppend: 'The following message is supplemental information from the user.',
        mode: 'code', model: 'test-model', providerId: '',
      } as Parameters<typeof startStream>[0]);
    });
    await chatArrived;
    assert.equal(chatResponses.length, 0, 'chat delivery still held');

    await act(async () => { hook.cancelMessage(itemId); });
    // Withdrawal was sent immediately (not waiting on steerResponseGate) and is now confirmed.
    await waitUntil(() => !findQueuedMessage(id, itemId), 'queue item removed only after withdraw confirmation');
    assert.equal(cancelRequests, 1, 'exactly one immediate withdrawal request');
    assert.equal((getDb().prepare('SELECT state FROM session_pending_steers WHERE session_id=? AND item_id=?')
      .get(id, itemId) as { state: string }).state, 'withdrawn');
    assert.equal(getQueueWithdrawalIntent(id, itemId), undefined);

    chatReleaseGate.resolve();
    steerResponseGate.resolve();
    await Promise.all([localSend, steerTask]);
    // Remount and verify no retained withdrawn head can trigger repeated 409s.
    await act(async () => { root.unmount(); });
    await act(async () => { root = create(createElement(Probe)); });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(peekMessage(id), null);
    assert.equal(chatResponses.length, 1);
    assert.equal(chatResponses[0].status, 409);
    assert.equal(chatResponses[0].body.code, 'STEER_WITHDRAWN');
    assert.equal(modelCalls, 0);

    await act(async () => { root.unmount(); });
    clearQueue(id);
    clearSnapshot(id);
    t.mock.restoreAll();
  }

  // HTTP 500 / network failure on withdrawal: item + retry entry remain; repeat cancel works.
  {
    const cwd = makeCwd('218-retry');
    const id = await makeSessionIn(cwd);
    setSessionRuntimeStatus(id, 'running');
    let hook!: ReturnType<typeof useMessageQueue>;
    function Probe() {
      const api = useMessageQueue(id);
      useEffect(() => { hook = api; });
      return null;
    }
    let root!: ReactTestRenderer;
    await act(async () => { root = create(createElement(Probe)); });
    let cancelMode: '500' | 'network' | 'ok' = '500';
    let cancelCalls = 0;
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (!body.cancel) return steerPOST(steerReq(id, body));
      cancelCalls++;
      if (cancelMode === '500') return new Response('server error', { status: 500 });
      if (cancelMode === 'network') throw new TypeError('network down');
      return steerPOST(steerReq(id, body));
    });

    let first = '';
    await act(async () => {
      first = hook.enqueue({ content: 'Q retry cancel' });
      await hook.steerQueuedMessage(first);
    });
    let drainSends = 0;
    registerSendFn(id, async () => { drainSends++; return false; });
    try {
      await act(async () => { hook.cancelMessage(first); });
      await act(flushMicrotasks);
      assert.equal(cancelCalls, 1);
      assert.ok(findQueuedMessage(id, first), 'failed withdrawal keeps item in queue');
      assert.equal(getQueueWithdrawalIntent(id, first), 'cancel');
      assert.equal((getDb().prepare('SELECT state FROM session_pending_steers WHERE session_id=? AND item_id=?')
        .get(id, first) as { state: string }).state, 'pending');

      // Drainer is blocked while withdrawal is unconfirmed.
      tryDrainNow(id);
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(drainSends, 0, 'unconfirmed withdrawal never releases drainer');

      // Re-cancel is not swallowed and succeeds.
      cancelMode = 'ok';
      await act(async () => { hook.cancelMessage(first); });
      await waitUntil(() => !findQueuedMessage(id, first), 'retry cancel confirmed removes item');
      assert.equal(cancelCalls, 2);
      assert.equal((getDb().prepare('SELECT state FROM session_pending_steers WHERE session_id=? AND item_id=?')
        .get(id, first) as { state: string }).state, 'withdrawn');

      // Edit on network failure keeps item and creates no draft; retry edit opens the draft.
      let second = '';
      await act(async () => {
        second = hook.enqueue({ content: 'Q retry edit' });
        await hook.steerQueuedMessage(second);
      });
      cancelMode = 'network';
      await act(async () => { hook.editMessage(second); });
      await act(flushMicrotasks);
      assert.ok(findQueuedMessage(id, second), 'network-failed edit withdrawal keeps item');
      assert.equal(getQueueEdit(id), undefined);
      cancelMode = 'ok';
      await act(async () => { hook.editMessage(second); });
      await waitUntil(() => getQueueEdit(id)?.content === 'Q retry edit', 'retry edit opens draft after withdrawal');
      assert.equal(findQueuedMessage(id, second), undefined);
      assert.equal((getDb().prepare('SELECT state FROM session_pending_steers WHERE session_id=? AND item_id=?')
        .get(id, second) as { state: string }).state, 'withdrawn');
      getQueueEdit(id)?.consume();

      // Editing a message already at the sending point is rejected without side effects.
      const third = hook.enqueue({ content: 'already sending', steerRequested: true });
      setQueueSending(third, true);
      const callsBeforeSendingEdit = cancelCalls;
      hook.editMessage(third);
      assert.equal(cancelCalls, callsBeforeSendingEdit, 'rejected edit sends no withdrawal');
      assert.ok(findQueuedMessage(id, third), 'rejected edit keeps original message');
      assert.equal(getQueueWithdrawalIntent(id, third), undefined);
      assert.equal(getQueueEdit(id), undefined);
      setQueueSending(third, false);
    } finally {
      unregisterSendFn(id);
      await act(async () => { root.unmount(); });
      clearQueue(id);
      clearSnapshot(id);
    }
    t.mock.restoreAll();
  }
});

test('#240 withdrawal in preparation window stages attachments/settings, cleans staging, and leaves B continuable', { timeout: 120_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: steerPOST } = await import('../../app/api/chat/steer/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const db = getDb();

  const cwd = makeCwd('240-prep');
  const providerB = createProvider({
    name: 'r11-provider-b-' + crypto.randomUUID(), protocol: 'openai',
    api_key: 'test-only', base_url: 'https://r11-b.invalid/v1',
  });
  const providerA = createProvider({
    name: 'r11-provider-a-' + crypto.randomUUID(), protocol: 'openai',
    api_key: 'test-only', base_url: 'https://r11-a.invalid/v1',
  });
  const parent = await makeInterruptedParent(cwd, providerB.id);
  setSessionRuntimeStatus(parent.sessionId, 'running');
  const itemId = 'q-prep-window-' + crypto.randomUUID().slice(0, 8);
  const accepted = await steerPOST(steerReq(parent.sessionId, { itemId }));
  assert.deepEqual(await accepted.json(), { pending: true });

  const uploadDir = path.join(cwd, '.zerone-uploads');
  const stagingParent = path.join(cwd, '.zerone-upload-staging');
  const countUploads = () => fs.existsSync(uploadDir) ? fs.readdirSync(uploadDir).length : 0;
  const stagingDirs = () => fs.existsSync(stagingParent) ? fs.readdirSync(stagingParent).length : 0;
  assert.equal(countUploads(), 0);

  // Deterministically withdraw once Q staged its attachment (first cloud_skills scan after staging),
  // before the registration transaction.
  const origPrepare = db.prepare.bind(db);
  let breakpointHit = false;
  let stagedAtBreakpoint = 0;
  const raw = db as unknown as { prepare: (sql: string, ...args: unknown[]) => unknown };
  raw.prepare = function (sql: string, ...args: unknown[]) {
    if (!breakpointHit && sql.includes('SELECT skill_name AS skillName FROM cloud_skills')) {
      const stagedDirs = fs.existsSync(stagingParent) ? fs.readdirSync(stagingParent) : [];
      if (stagedDirs.length > 0) {
        breakpointHit = true;
        stagedAtBreakpoint = stagedDirs.length;
        const withdrawn = new ContinueClaimStore(db).withdrawPendingSteer(parent.sessionId, itemId);
        assert.ok(withdrawn);
      }
    }
    return (origPrepare as unknown as (sql: string, ...a: unknown[]) => unknown)(sql, ...args);
  };
  try {
    let modelCalls = 0;
    t.mock.method(globalThis, 'fetch', async () => { modelCalls++; return sseAnswer('Q 不应执行'); });
    const qRes = await chatPOST(chatReq(parent.sessionId, 'Q 附件', {
      queueItemId: itemId,
      provider_id: providerA.id,
      model: 'model-a',
      userPromptAppend: 'The following message is supplemental information from the user.',
      files: [{ id: 'q-file-1', name: 'q-only.txt', type: 'text/plain', size: 8, data: Buffer.from('Q_SECRET').toString('base64') }],
    }));
    assert.equal(breakpointHit, true, 'pre-registration breakpoint after staging reached');
    assert.equal(stagedAtBreakpoint, 1, 'attachment staged before breakpoint');
    assert.equal(qRes.status, 409, await qRes.clone().text());
    assert.equal((await qRes.json()).code, 'STEER_WITHDRAWN');
    assert.equal(modelCalls, 0);
    assert.equal(countUploads(), 0, 'no attachment residue after withdrawn preparation');
    assert.equal(stagingDirs(), 0, 'staging directory cleaned');
    const sessionAfterQ = db.prepare('SELECT model, provider_id, title FROM chat_sessions WHERE id=?')
      .get(parent.sessionId) as { model: string; provider_id: string; title: string };
    assert.equal(sessionAfterQ.model, 'test-model');
    assert.equal(sessionAfterQ.provider_id, providerB.id, 'B provider preserved');

    // B continues normally once on B's provider/model.
    t.mock.restoreAll();
    let bCalls = 0;
    t.mock.method(globalThis, 'fetch', async () => { bCalls++; return sseAnswer('B 完成'); });
    const bRes = await continuePOST(continueReq(parent.sessionId, parent.parentGenerationId));
    assert.equal(bRes.status, 200, await bRes.clone().text());
    await waitCollect(parent.sessionId);
    assert.equal(bCalls, 1, 'B continuation runs once on B provider');
  } finally {
    Reflect.deleteProperty(db, 'prepare');
  }
  t.mock.restoreAll();

  // Positive control: non-withdrawn staged attachment and session config commit with accepted registration.
  const positiveCwd = makeCwd('240-commit');
  const positiveId = await makeSessionIn(positiveCwd, '', providerB.id, 'model-b');
  const positiveUploads = path.join(positiveCwd, '.zerone-uploads');
  t.mock.method(globalThis, 'fetch', async () => sseAnswer('Q 正常完成'));
  const okRes = await chatPOST(chatReq(positiveId, '正常带附件', {
    provider_id: providerA.id,
    model: 'model-a',
    files: [{ id: 'committed-file-1', name: 'committed.txt', type: 'text/plain', size: 9, data: Buffer.from('COMMIT_OK').toString('base64') }],
  }));
  assert.equal(okRes.status, 200, await okRes.clone().text());
  await waitCollect(positiveId);
  const committedFiles = fs.existsSync(positiveUploads) ? fs.readdirSync(positiveUploads) : [];
  assert.equal(committedFiles.length, 1, 'staged upload promoted on commit: ' + JSON.stringify(committedFiles));
  assert.ok(committedFiles[0].endsWith('-committed.txt'));
  assert.equal(fs.readFileSync(path.join(positiveUploads, committedFiles[0]), 'utf8'), 'COMMIT_OK');
  const committedSession = db.prepare('SELECT provider_id, model FROM chat_sessions WHERE id=?').get(positiveId);
  assert.deepEqual(committedSession, { provider_id: providerA.id, model: 'model-a' });
  assert.equal(fs.existsSync(path.join(positiveCwd, '.zerone-upload-staging')), false);
  clearSnapshot(positiveId);
  clearSnapshot(parent.sessionId);
  t.mock.restoreAll();
});

test('#220/#238 local uninstall and project SKILL.md edits block Skill/tool and model before old body or writes; unmounted control passes', { timeout: 180_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const db = getDb();

  // A: local ~/.zerone/skills skill uninstalled via app route after first model response requests Skill.
  {
    const skillName = 'r11-local-' + crypto.randomUUID().slice(0, 8);
    const marker = 'R11_LOCAL_ORIGINAL_BODY_' + skillName;
    const skillDir = path.join(getZeroneSkillsDir(), skillName);
    writeSkill(skillDir, skillName, marker);
    const cwd = makeCwd('local-uninstall');
    const agentId = 'r11-agent-' + crypto.randomUUID().slice(0, 6);
    saveAgentConfigs([{ id: agentId, config: { description: { en: 'a' }, systemPrompt: 'a', allowedTools: ['Skill', 'Edit', 'Read'] } }]);
    const id = await makeSessionIn(cwd, agentId);
    let calls = 0;
    let skillPathGone = false;
    t.mock.method(globalThis, 'fetch', async () => {
      calls++;
      if (calls === 1) {
        await uninstallLocalViaRoute(skillName);
        skillPathGone = !fs.existsSync(skillDir);
        return sseToolCall('Skill', { skill: skillName });
      }
      return sseToolCall('Edit', { file_path: path.join(cwd, 'should-not-write.txt'), content: 'STALE_SKILL_RAN' });
    });
    try {
      const res = await chatPOST(chatReq(id, '使用本地技能'));
      assert.equal(res.status, 200, await res.clone().text());
      await waitCollect(id);
      assert.equal(skillPathGone, true, 'local skill directory removed through app uninstall');
      assert.ok(calls <= 1, `post-uninstall Skill / model loop must be blocked, calls=${calls}`);
      assert.equal(fs.existsSync(path.join(cwd, 'should-not-write.txt')), false);
    } finally {
      fs.rmSync(skillDir, { recursive: true, force: true });
      clearSnapshot(id);
      t.mock.restoreAll();
    }
  }

  // B: project .agents/skills SKILL.md body changed mid-run -> Edit carrying old instruction blocked.
  {
    const skillName = 'r11-proj-' + crypto.randomUUID().slice(0, 8);
    const cwd = makeCwd('project-edit');
    const file = writeSkill(path.join(cwd, '.agents', 'skills', skillName), skillName, 'PROJECT_V1_MARKER');
    const target = path.join(cwd, 'project-edit-target.txt');
    const id = await makeSessionIn(cwd);
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      calls++;
      if (calls === 1) {
        writeSkill(path.dirname(file), skillName, 'PROJECT_V2_CHANGED_MARKER');
        return sseToolCall('Edit', { file_path: target, content: 'OLD_BODY_EXECUTED' });
      }
      return sseAnswer('不应继续');
    });
    try {
      const res = await chatPOST(chatReq(id, '修改项目技能后执行'));
      assert.equal(res.status, 200, await res.clone().text());
      await waitCollect(id);
      assert.equal(calls, 1, 'project skill content drift blocks follow-up outbound');
      assert.equal(fs.existsSync(target), false);
    } finally {
      clearSnapshot(id);
      t.mock.restoreAll();
    }
  }

  // C: project SKILL.md removed/moved while a subagent runs -> helper Edit blocked; plus unmounted control completes.
  {
    const skillName = 'r11-helper-proj-' + crypto.randomUUID().slice(0, 8);
    const cwd = makeCwd('helper-project-remove');
    const skillDir = path.join(cwd, '.agents', 'skills', skillName);
    const skillFile = writeSkill(skillDir, skillName, 'HELPER_PROJECT_BODY');
    const mainAgent = 'r11-main-' + crypto.randomUUID().slice(0, 6);
    const helperId = 'r11-helper-' + crypto.randomUUID().slice(0, 6);
    saveAgentConfigs([
      { id: mainAgent, config: { description: { en: 'm' }, systemPrompt: 'm', allowedTools: ['Task', 'Read'], defaultSkills: [] }, subagents: [helperId] },
      { id: helperId, config: { description: { en: 'h' }, systemPrompt: 'h', allowedTools: ['Skill', 'Edit'], defaultSkills: [skillName] } },
    ]);
    const id = await makeSessionIn(cwd, mainAgent);
    const target = path.join(cwd, 'helper-target.txt');
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      calls++;
      if (calls === 1) {
        const moved = path.join(skillDir, 'SKILL.md.moved');
        fs.renameSync(skillFile, moved);
        return sseToolCall('Task', { prompt: '写文件', description: 'write', subagent_name: helperId });
      }
      if (calls === 2) return sseToolCall('Edit', { file_path: target, content: 'HELPER_STALE_WRITE' });
      return sseAnswer('收尾');
    });
    try {
      const res = await chatPOST(chatReq(id, '委派子专家'));
      assert.equal(res.status, 200, await res.clone().text());
      await waitCollect(id);
      assert.ok(calls >= 1);
      assert.equal(fs.existsSync(target), false, 'helper Edit blocked after mounted project SKILL.md removed');
    } finally {
      clearSnapshot(id);
      t.mock.restoreAll();
    }

    // Unmounted skill (Skill not allowed for agent) changing on disk must not false-block completion.
    const unmountedName = 'r11-unmounted-' + crypto.randomUUID().slice(0, 8);
    const unmountedDir = path.join(cwd, 'unmounted-cwd');
    fs.mkdirSync(unmountedDir, { recursive: true });
    const unmountedFile = writeSkill(path.join(unmountedDir, '.agents', 'skills', unmountedName), unmountedName, 'UNMOUNTED_V1');
    const readOnlyAgent = 'r11-readonly-' + crypto.randomUUID().slice(0, 6);
    saveAgentConfigs([{ id: readOnlyAgent, config: { description: { en: 'r' }, systemPrompt: 'r', allowedTools: ['Read'] } }]);
    const controlId = await makeSessionIn(unmountedDir, readOnlyAgent);
    let controlCalls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      controlCalls++;
      writeSkill(path.dirname(unmountedFile), unmountedName, 'UNMOUNTED_V2_CHANGED');
      return sseAnswer('正常完成');
    });
    const controlRes = await chatPOST(chatReq(controlId, '只读普通对话'));
    assert.equal(controlRes.status, 200, await controlRes.clone().text());
    await waitCollect(controlId);
    assert.equal(controlCalls, 1, 'unmounted skill disk change must not false-block');
    assert.equal(db.prepare('SELECT business_outcome FROM stream_generations WHERE session_id=? ORDER BY started_at DESC LIMIT 1').pluck().get(controlId), 'completed');
    clearSnapshot(controlId);
    t.mock.restoreAll();
  }
});
