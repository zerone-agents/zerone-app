import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { createSession, createProvider, closeDb, getDb, StreamGenerationStore } from '../../lib/db';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { getPendingCollect } from '../../lib/pending-collects';
import { getStreamRegistry } from '../../lib/stream-registry';
import { getMemoryService, stopMemoryService } from '../../lib/memory/service';
import { enqueueMessage, steerMessage, removeMessage, clearQueue, getQueue } from '../../lib/message-queue';
import { resetShutdownGateForTests } from '../../lib/shutdown-gate';

test.beforeEach(() => resetShutdownGateForTests());
test.afterEach(() => resetShutdownGateForTests());

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function sseAnswer(text = '完成'): Response {
  const chunk = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
    choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] };
  const end = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(end)}\n\ndata: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

function chatReq(sessionId: string, content: string, withImage = false): NextRequest {
  return new NextRequest('http://localhost/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      session_id: sessionId, content, model: 'test-model',
      clientMessageId: 'temp-' + crypto.randomUUID(),
      ...(withImage ? { files: [{ id: 'img1', name: 'one.png', type: 'image/png', size: 68, data: PNG_1PX }] } : {}),
    }),
  });
}

function continueReq(sessionId: string, parentGenerationId: string): NextRequest {
  return new NextRequest('http://localhost/api/chat/continue', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, expectedGenerationId: parentGenerationId }),
  });
}

async function waitUntil(predicate: () => boolean, message: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(message);
}

async function waitCollect(sessionId: string): Promise<void> {
  const pending = getPendingCollect(sessionId);
  if (pending) await pending;
}

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.ZERONE_TEST_DATA_DIR_OWNER_PID;
  return env;
}

function runChild(code: string): void {
  const result = spawnSync(process.execPath, [
    './node_modules/tsx/dist/cli.mjs', '--import', './src/__tests__/unit/setup.ts', '--eval', code,
  ], { cwd: repoRoot, env: childEnv(), encoding: 'utf8', timeout: 30_000 });
  assert.equal(result.status, 0, result.stderr);
}

function crossProcessInterrupt(sessionId: string): Record<string, unknown> {
  const code = `(async () => {
    const route = require('./src/app/api/chat/interrupt/route.ts');
    const { NextRequest } = require('next/server');
    const dbMod = require('./src/lib/db/index.ts');
    const res = await route.POST(new NextRequest('http://localhost/api/chat/interrupt', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: ${JSON.stringify(sessionId)} }),
    }));
    const body = await res.json();
    dbMod.closeDb();
    require('node:fs').writeSync(1, '\\nRESULT:' + JSON.stringify(body));
    process.exit(0);
  })().catch(e => { require('node:fs').writeSync(2, String(e && e.stack || e)); process.exit(1); })`;
  const result = spawnSync(process.execPath, [
    './node_modules/tsx/dist/cli.mjs', '--import', './src/__tests__/unit/setup.ts', '--eval', code,
  ], { cwd: repoRoot, env: childEnv(), encoding: 'utf8', timeout: 30_000 });
  assert.equal(result.status, 0, result.stderr);
  const line = result.stdout.split('\n').find(l => l.startsWith('RESULT:'));
  assert.ok(line, result.stdout);
  return JSON.parse(line.slice('RESULT:'.length)) as Record<string, unknown>;
}

function setShutdownToken(t: { after: (fn: () => void) => void }, token: string): void {
  const prev = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
  process.env.ZERONE_CRON_SHUTDOWN_TOKEN = token;
  t.after(() => {
    if (prev === undefined) delete process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
    else process.env.ZERONE_CRON_SHUTDOWN_TOKEN = prev;
  });
}

async function makeInterruptedParent(opts: { agentId?: string } = {}) {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const provider = createProvider({ name: 's7-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only', base_url: 'https://s7.invalid/v1' });
  const cwd = process.env.ZERONE_DATA_DIR!;
  const { id } = createSession('s7 parent', 'test-model', undefined, cwd);
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=?, agent_id=? WHERE id=?')
    .run(provider.id, 'test-model', cwd, opts.agentId ?? '', id);
  const parentGenerationId = crypto.randomUUID();
  new StreamGenerationStore(db).registerStreamGeneration(id, parentGenerationId, Date.now(), {
    clientMessageId: 'temp-' + crypto.randomUUID(), content: '原始指令A',
  }, { originKind: 'interactive' });
  const runtime = await createAppSessionRuntime(id, parentGenerationId);
  const sdkSessionId = runtime.agentOptions.sessionId!;
  const binding = { appSessionId: id, sessionId: sdkSessionId, rootSessionId: sdkSessionId };
  try {
    await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator, binding,
      { role: 'user', content: '原始指令A' }, true));
  } finally { await runtime.close(); }
  db.prepare(`UPDATE stream_generations SET interrupted_at=?, business_outcome='interrupted', continuable=1
    WHERE session_id=? AND generation_id=?`).run(Date.now(), id, parentGenerationId);
  return { id, parentGenerationId, providerId: provider.id, db };
}

test.after(async () => {
  getStreamRegistry().dispose();
  await stopMemoryService();
  closeDb();
});

test('#167 archive at memory.bind blocks outbound and synchronously finalizes C; archive-before-resume 403', { timeout: 120_000 }, async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { PATCH: patchSession } = await import('../../app/api/chat/sessions/[id]/route');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('不应发出'); });

  const parent = await makeInterruptedParent();
  const svc = await getMemoryService();
  const origBind = svc.bind.bind(svc);
  let archived = false;
  t.mock.method(svc, 'bind', async (context: Parameters<typeof svc.bind>[0], policy?: Parameters<typeof svc.bind>[1]) => {
    if (context.sessionId === parent.id && !archived) {
      archived = true;
      const res = await patchSession(new NextRequest(`http://localhost/api/chat/sessions/${parent.id}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'archived' }),
      }), { params: Promise.resolve({ id: parent.id }) });
      assert.equal(res.status, 200);
    }
    return origBind(context, policy);
  });
  const res = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  if (res.status === 200) await waitCollect(parent.id);
  await waitUntil(() => archived, 'memory.bind archive breakpoint not reached');
  assert.equal(calls, 0, 'no model request after archive');
  const childRow = db.prepare(`SELECT generation_id, business_outcome FROM stream_generations
    WHERE session_id=? AND origin_kind='continuation' ORDER BY started_at DESC LIMIT 1`).get(parent.id) as { generation_id: string; business_outcome: string } | undefined;
  if (childRow) {
    assert.notEqual(childRow.business_outcome, 'completed');
    assert.notEqual(childRow.business_outcome, 'running');
    const active = db.prepare('SELECT active_generation_id FROM stream_session_revisions WHERE session_id=?').pluck().get(parent.id);
    assert.notEqual(active, childRow.generation_id);
  }
  t.mock.restoreAll();

  const before = await makeInterruptedParent();
  const arch = await patchSession(new NextRequest(`http://localhost/api/chat/sessions/${before.id}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'archived' }),
  }), { params: Promise.resolve({ id: before.id }) });
  assert.equal(arch.status, 200);
  assert.equal((await continuePOST(continueReq(before.id, before.parentGenerationId))).status, 403);
  assert.equal(calls, 0);
});

test('#169 cross-process stop during image request blocks SDK internal image-to-text retry; unstopped control sends 2', { timeout: 120_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");

  for (const stopped of [true, false]) {
    const provider = createProvider({ name: 'img-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only', base_url: 'https://img.invalid/v1' });
    const cwd = process.env.ZERONE_DATA_DIR!;
    const { id } = createSession('img stop', 'test-model', undefined, cwd);
    db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, 'test-model', cwd, id);
    let calls = 0;
    let releaseFirst!: (res: Response) => void;
    const bodies: string[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
      calls++;
      bodies.push(String(init?.body ?? ''));
      if (calls === 1) return new Promise<Response>(resolve => { releaseFirst = resolve; });
      return sseAnswer('去图降级答复');
    });
    const res = await chatPOST(chatReq(id, '识别这张图', true));
    assert.equal(res.status, 200, await res.clone().text());
    await waitUntil(() => calls === 1, 'image request not started');
    assert.match(bodies[0]!, /image_url/);
    if (stopped) {
      const interrupt = crossProcessInterrupt(id);
      assert.equal(interrupt.accepted, true, JSON.stringify(interrupt));
    }
    releaseFirst!(new Response(JSON.stringify({ error: { message: 'image not supported by model' } }), {
      status: 400, headers: { 'content-type': 'application/json' },
    }));
    await waitCollect(id);
    assert.equal(calls, stopped ? 1 : 2, `${stopped}: ${JSON.stringify(bodies)}`);
    t.mock.restoreAll();
  }
});

test('#171 accepted pending steer blocks old A manual resume until explicit withdrawal', { timeout: 120_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: steerPOST } = await import('../../app/api/chat/steer/route');
  const { POST: shutdownPOST } = await import('../../app/api/chat/shutdown/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  setShutdownToken(t, 'steer171-token');
  const provider = createProvider({ name: 'steer-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only', base_url: 'https://steer.invalid/v1' });
  const cwd = process.env.ZERONE_DATA_DIR!;
  const { id } = createSession('steer task', 'test-model', undefined, cwd);
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, 'test-model', cwd, id);

  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    calls++;
    if (calls === 1) {
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
        if (init?.signal?.aborted) onAbort();
        else init?.signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    return sseAnswer('撤回撤入后续跑完成');
  });
  const started = await chatPOST(chatReq(id, '请修改合成文件'));
  assert.equal(started.status, 200);
  await waitUntil(() => calls === 1, 'A request not started');
  const parentId = db.prepare('SELECT generation_id FROM stream_generations WHERE session_id=? ORDER BY started_at DESC LIMIT 1').pluck().get(id) as string;

  const itemId = enqueueMessage(id, { content: '先别改文件' } as Parameters<typeof enqueueMessage>[1]);
  assert.equal(steerMessage(id, itemId), true);
  const steerRes = await steerPOST(new NextRequest('http://localhost/api/chat/steer', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: id }),
  }));
  const steerBody = await steerRes.json() as { pending?: boolean };
  assert.equal(steerRes.status, 200, JSON.stringify(steerBody));
  assert.equal(steerBody.pending, true);
  assert.equal(db.prepare('SELECT runtime_status FROM chat_sessions WHERE id=?').pluck().get(id), 'steering');

  const shutdown = await shutdownPOST(new Request('http://localhost/api/chat/shutdown', {
    method: 'POST', headers: { authorization: 'Bearer steer171-token' },
  }));
  assert.equal(shutdown.status, 200);
  await waitCollect(id);
  resetShutdownGateForTests(); // simulate restarted process after shutdown drain
  assert.equal(getQueue(id).length, 1);
  assert.equal(db.prepare('SELECT runtime_status FROM chat_sessions WHERE id=?').pluck().get(id), 'idle');

  const blocked = await continuePOST(continueReq(id, parentId));
  const blockedBody = await blocked.json() as Record<string, unknown>;
  assert.equal(blocked.status, 409, JSON.stringify(blockedBody));
  assert.equal(blockedBody.code, 'PARENT_STEER_PENDING_MANUAL_REQUIRED', JSON.stringify(blockedBody));
  assert.equal(calls, 1, 'no model replay while steer intent is pending');

  removeMessage(id, itemId);
  const withdraw = await steerPOST(new NextRequest('http://localhost/api/chat/steer', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: id, cancel: true }),
  }));
  assert.equal((await withdraw.json() as { pending?: boolean }).pending, false);

  const allowed = await continuePOST(continueReq(id, parentId));
  const allowedBody = await allowed.json() as Record<string, unknown>;
  assert.equal(allowed.status, 200, JSON.stringify(allowedBody));
  await waitCollect(id);
  assert.equal(calls, 2, 'after explicit withdrawal manual continuation may run');
  clearQueue(id);
});

test('#173 helper subagent digest changes reject; unreferenced expert change is excluded', { timeout: 120_000 }, async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { POST: persistPOST } = await import('../../app/api/agents/persist-configs/route');
  const { saveAgentConfigs } = await import('../../lib/db');
  const mainId = 'expert-' + crypto.randomUUID().slice(0, 8);
  const helperId = 'helper-' + crypto.randomUUID().slice(0, 8);
  const otherId = 'other-' + crypto.randomUUID().slice(0, 8);
  const main = { description: { en: 'main' }, systemPrompt: '主提示', allowedTools: ['Read', 'Task'], permissionMode: 'default' };
  const helper = { description: { en: 'alpha_helper' }, systemPrompt: '帮助提示 alpha', allowedTools: ['Read'] };
  saveAgentConfigs([
    { id: mainId, config: main, subagents: [helperId] },
    { id: helperId, config: helper },
    { id: otherId, config: { ...helper, systemPrompt: '未引用专家' } },
  ]);

  // Unreferenced expert change keeps digest stable and continuation succeeds.
  const unrelated = await makeInterruptedParent({ agentId: mainId });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('未引用专家变更不影响'); });
  const save = async (agents: unknown[]) => {
    const res = await persistPOST(new NextRequest('http://localhost/api/agents/persist-configs', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agents }),
    }));
    assert.equal(res.status, 200);
  };
  await save([{ id: otherId, config: { ...helper, systemPrompt: '其他专家已改' } }]);
  const ok = await continuePOST(continueReq(unrelated.id, unrelated.parentGenerationId));
  assert.equal(ok.status, 200, JSON.stringify(await ok.clone().json()));
  await waitCollect(unrelated.id);
  assert.equal(calls, 1);

  // Referenced helper prompt/tool/description change is rejected before dispatch.
  for (const changed of [
    { ...helper, description: { en: 'beta_helper' } },
    { ...helper, systemPrompt: '帮助提示 beta' },
    { ...helper, allowedTools: ['Glob'] },
  ]) {
    const parent = await makeInterruptedParent({ agentId: mainId });
    const beforeCalls: number = calls;
    await save([{ id: helperId, config: changed }]);
    const res = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
    const body = await res.json() as Record<string, unknown>;
    assert.equal(res.status, 409, JSON.stringify(body));
    assert.equal(body.code, 'BOUND_AGENT_CONFIG_CHANGED', JSON.stringify(body));
    assert.equal(calls, beforeCalls, 'helper drift never reaches model');
    await save([{ id: helperId, config: helper }]);
  }
  t.mock.restoreAll();
});

test('#176 ordinary G re-verifies preset config at memory.bind and blocks five drift groups while allowing rotation', { timeout: 180_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { replaceProviderPresets, getVendorPresets, getPreset } = await import('../../lib/provider-catalog-sync');
  const { createFromPreset } = await import('../../lib/provider-service');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const originalPresets = getVendorPresets();
  const toRemote = (p: (typeof originalPresets)[number]) => ({
    ...p, id: 1, description: '', descriptionEn: '', createdAt: '', updatedAt: '', builtin: p.builtin ?? true,
    lockedApiKey: p.lockedApiKey ?? '',
  });
  t.after(() => { try { replaceProviderPresets(originalPresets.map(toRemote)); } catch { /* best effort */ } });
  const makePreset = (key: string, baseUrl: string, lockedApiKey: string) => ({
    id: 1, key, name: key, description: '', descriptionEn: '', protocol: 'openai' as const,
    authStyle: 'api_key' as const, baseUrl,
    defaultModels: [{ modelId: 'preset-model', displayName: 'Preset Model', contextWindow: 100000 }],
    fields: [], iconKey: 'x', builtin: true, lockedApiKey, createdAt: '', updatedAt: '',
  });

  for (const mode of ['url', 'model', 'empty', 'remove', 'credential', 'rotate'] as const) {
    const key = 'g176-' + mode + '-' + crypto.randomUUID().slice(0, 8);
    replaceProviderPresets([...getVendorPresets().map(toRemote), makePreset(key, 'https://orig176.invalid/v1', 'preset-key-1')]);
    const provider = createFromPreset(key);
    const cwd = process.env.ZERONE_DATA_DIR!;
    const { id } = createSession('g176-' + mode, 'preset-model', undefined, cwd);
    db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, 'preset-model', cwd, id);
    let calls = 0;
    const urls: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: unknown) => {
      calls++;
      urls.push(String(url));
      return sseAnswer('普通发送完成');
    });
    const norm = `const m = require('./src/lib/provider-catalog-sync.ts'); const toRemote = p => ({ ...p, id: 1, description: '', descriptionEn: '', createdAt: '', updatedAt: '', builtin: !!p.builtin, lockedApiKey: p.lockedApiKey || '' });`;
    let mutateBody = '';
    if (mode === 'url') mutateBody = `const list = m.getVendorPresets().map(p => p.key === ${JSON.stringify(key)} ? { ...p, baseUrl: 'https://changed176.invalid/v1' } : p); m.replaceProviderPresets(list.map(toRemote));`;
    else if (mode === 'model') mutateBody = `const list = m.getVendorPresets().map(p => p.key === ${JSON.stringify(key)} ? { ...p, defaultModels: [{ ...p.defaultModels[0], modelId: 'replacement-model-176' }] } : p); m.replaceProviderPresets(list.map(toRemote));`;
    else if (mode === 'empty') mutateBody = `const list = m.getVendorPresets().map(p => p.key === ${JSON.stringify(key)} ? { ...p, defaultModels: [] } : p); m.replaceProviderPresets(list.map(toRemote));`;
    else if (mode === 'remove') mutateBody = `m.replaceProviderPresets(m.getVendorPresets().filter(p => p.key !== ${JSON.stringify(key)}).map(toRemote));`;
    else if (mode === 'credential') mutateBody = `const list = m.getVendorPresets().map(p => p.key === ${JSON.stringify(key)} ? { ...p, lockedApiKey: '' } : p); m.replaceProviderPresets(list.map(toRemote));`;
    else mutateBody = `const list = m.getVendorPresets().map(p => p.key === ${JSON.stringify(key)} ? { ...p, lockedApiKey: 'preset-key-2' } : p); m.replaceProviderPresets(list.map(toRemote));`;

    const svc = await getMemoryService();
    const origBind = svc.bind.bind(svc);
    let mutated = false;
    t.mock.method(svc, 'bind', async (context: Parameters<typeof svc.bind>[0], policy?: Parameters<typeof svc.bind>[1]) => {
      if (context.sessionId === id && !mutated) {
        mutated = true;
        runChild(`(() => { ${norm} ${mutateBody} })()`);
        assert.ok(getPreset(key) || mode === 'remove');
      }
      return origBind(context, policy);
    });
    const chat = await chatPOST(chatReq(id, '普通发送原配置', false));
    const chatBody = await chat.text();
    if (chat.status === 200) await waitCollect(id);
    await waitUntil(() => mutated, 'ordinary memory.bind breakpoint reached');
    assert.equal(mutated, true);
    assert.equal(calls, mode === 'rotate' ? 1 : 0, `${mode}: status=${chat.status} body=${chatBody} urls=${JSON.stringify(urls)}`);
    assert.ok(urls.every(u => !u.includes('changed176.invalid')));
    if (mode === 'rotate') {
      const outcome = db.prepare('SELECT business_outcome FROM stream_generations WHERE session_id=? ORDER BY started_at DESC LIMIT 1').pluck().get(id);
      assert.equal(outcome, 'completed', `rotate should complete: ${outcome}`);
    }
    t.mock.restoreAll();
  }
});

test('#175 sealed interrupted C without holder never reports inProgress when ordinary B lock is active', { timeout: 90_000 }, async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { ContinueClaimStore, acquireSessionLock, releaseSessionLock } = await import('../../lib/db');
  const parent = await makeInterruptedParent();
  const claims = new ContinueClaimStore(parent.db);
  const prep = claims.prepareManualClaim({ sessionId: parent.id, parentGenerationId: parent.parentGenerationId });
  const childId = prep.claim.child_generation_id!;
  assert.equal(claims.dispatchClaim({
    sessionId: parent.id, parentGenerationId: parent.parentGenerationId, holderLockId: 'old-c-lock',
  }).dispatched, true);
  const runtime = await createAppSessionRuntime(parent.id, childId);
  try {
    await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator, {
      appSessionId: parent.id, sessionId: runtime.agentOptions.sessionId!, rootSessionId: runtime.agentOptions.sessionId!,
    }, { role: 'user', content: '续跑内部输入' }, true));
  } finally { await runtime.close(); }
  new StreamGenerationStore(parent.db).recordStreamEndEvidence(parent.id, childId, 'interrupted');
  parent.db.prepare(`UPDATE stream_generations SET business_outcome='interrupted', interrupted_at=?, terminal_seq=NULL, commit_token=NULL
    WHERE session_id=? AND generation_id=?`).run(Date.now(), parent.id, childId);

  assert.equal(acquireSessionLock(parent.id, 'ordinary-b-lock', 'chat', 600), true);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer(); });
  try {
    const res = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
    const body = await res.json() as Record<string, unknown>;
    assert.equal(res.status, 409, JSON.stringify(body));
    assert.equal(body.code, 'CONTINUE_CHILD_HANDOFF_PENDING', JSON.stringify(body));
    assert.equal(body.inProgress, false, JSON.stringify(body));
    assert.equal(calls, 0);
  } finally {
    releaseSessionLock(parent.id, 'ordinary-b-lock');
  }
});
