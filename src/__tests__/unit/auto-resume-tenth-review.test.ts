import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import {
  createSession, createProvider, closeDb, getDb, StreamGenerationStore,
  saveAgentConfigs, setAgentSkillEnabled, activateManagedSkillVersion,
  setSessionRuntimeStatus,
} from '../../lib/db';
import { ContinueClaimStore } from '../../lib/db/continue-claims';
import { getPendingCollect } from '../../lib/pending-collects';
import { resetShutdownGateForTests } from '../../lib/shutdown-gate';

test.beforeEach(() => resetShutdownGateForTests());
test.afterEach(() => resetShutdownGateForTests());
import { getStreamRegistry } from '../../lib/stream-registry';
import { stopMemoryService } from '../../lib/memory/service';
import { useMessageQueue } from '../../hooks/useMessageQueue';
import { clearQueue } from '../../lib/message-queue';
import { computeCurrentSkillsDigest } from '../../lib/agent-client/skill-binding-digest';
import { resolveAgentRuntimeSnapshot } from '../../lib/agent-runtime-snapshot';
import { clearSnapshot, getSnapshot } from '../../lib/stream-session-manager';
import { getChatErrorPresentation } from '../../lib/chat-error-display';
import { translate } from '../../i18n';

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

async function makeSession(agentId = '', providerId?: string, model = 'test-model'): Promise<string> {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const pid = providerId ?? createProvider({
    name: 'r10-' + crypto.randomUUID(), protocol: 'openai',
    api_key: 'test-only', base_url: 'https://r10.invalid/v1',
  }).id;
  const cwd = process.env.ZERONE_DATA_DIR!;
  const { id } = createSession('r10', model, undefined, cwd);
  db.prepare(`UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=?, agent_id=?,
    permission_profile='full_access' WHERE id=?`).run(pid, model, cwd, agentId, id);
  return id;
}

async function makeCleanInterruptedParent(agentId = ''): Promise<{ id: string; parentGenerationId: string; providerId: string }> {
  const { createAppSessionRuntime } = await import('../../lib/session-store/runtime');
  const { appendSessionMessage } = await import('../../lib/session-store/operations');
  const db = getDb();
  const provider = createProvider({
    name: 'r10-parent-' + crypto.randomUUID(), protocol: 'openai',
    api_key: 'test-only', base_url: 'https://r10.invalid/v1',
  });
  const id = await makeSession(agentId, provider.id);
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
  return { id, parentGenerationId, providerId: provider.id };
}

async function freezeParentSkillDigest(sessionId: string, parentGenerationId: string, agentId: string) {
  const db = getDb();
  const runtimeConfig = resolveAgentRuntimeSnapshot(db, agentId).runtimeConfig;
  const digest = await computeCurrentSkillsDigest({
    cwd: process.env.ZERONE_DATA_DIR!, mainAgentId: agentId, runtimeConfig,
  });
  db.prepare('UPDATE stream_generations SET bound_skill_digest=? WHERE session_id=? AND generation_id=?')
    .run(digest, sessionId, parentGenerationId);
  return digest;
}

async function installManagedSkill(name: string, commandName: string, body: string, fileHash: string) {
  const zip = new JSZip();
  zip.file('SKILL.md', `---\nname: ${commandName}\ndescription: ${commandName} desc\n---\n${body}`);
  const archive = await zip.generateAsync({ type: 'arraybuffer' });
  const { POST: installCloudRoute } = await import('../../app/api/skills/install-cloud/route');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(archive)) as typeof fetch;
  try {
    const res = await installCloudRoute(new NextRequest('http://localhost/api/skills/install-cloud', {
      method: 'POST',
      body: JSON.stringify({ type: 'expert', name, url: 'https://example.test/' + name + '.zip', fileHash, version: fileHash }),
    }));
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal((await res.json()).success, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function installLoadTodosOnceBreakpoint(t: test.TestContext, onHit: () => void, match?: (stack: string) => boolean) {
  const db = getDb();
  const origPrepare = db.prepare.bind(db);
  let hit = false;
  const raw = db as unknown as { prepare: (sql: string, ...args: unknown[]) => unknown };
  raw.prepare = function (sql: string, ...args: unknown[]) {
    if (!hit && sql === 'SELECT * FROM sdk_sessions WHERE session_id = ?') {
      const stack = new Error().stack ?? '';
      if (stack.includes('loadTodos') && (!match || match(stack))) {
        hit = true;
        onHit();
      }
    }
    return (origPrepare as unknown as (sql: string, ...a: unknown[]) => unknown)(sql, ...args);
  };
  t.after(() => { Reflect.deleteProperty(db, 'prepare'); });
  return () => hit;
}

test.after(async () => {
  getStreamRegistry().dispose();
  await stopMemoryService();
  closeDb();
});

test('#218 lost /steer 200 or non-OK: cancel/edit after remount withdraws durable pending and late /chat is STEER_WITHDRAWN', { timeout: 90_000 }, async t => {
  const { POST: steerPOST } = await import('../../app/api/chat/steer/route');
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const db = getDb();
  for (const mode of ['throw-cancel', '502-edit'] as const) {
    const id = await makeSession();
    const target = path.join(process.env.ZERONE_DATA_DIR!, `r10-218-${mode}.txt`);
    fs.writeFileSync(target, 'KEEP_ME');
    setSessionRuntimeStatus(id, 'running');

    let hook!: ReturnType<typeof useMessageQueue>;
    function Probe() {
      const api = useMessageQueue(id);
      useEffect(() => { hook = api; });
      return null;
    }
    let root!: ReactTestRenderer;
    await act(async () => { root = create(createElement(Probe)); });
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { cancel?: boolean };
      const res = await steerPOST(new NextRequest('http://localhost/api/chat/steer', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: id, ...body }),
      }));
      if (body.cancel) return res;
      if (mode === 'throw-cancel') throw new TypeError('response lost after commit');
      return new Response('proxy lost response', { status: 502 });
    });

    let itemId = '';
    await act(async () => {
      itemId = hook.enqueue({ content: '修改文件', steerOrder: undefined } as never);
    });
    await act(async () => { await hook.steerQueuedMessage(itemId); });
    assert.equal((db.prepare(`SELECT state FROM session_pending_steers WHERE session_id=? AND item_id=?`).get(id, itemId) as { state: string }).state, 'pending');
    if (mode === 'throw-cancel') assert.notEqual(hook.queue.find(m => m.id === itemId)?.steerOrder, undefined);

    // Remount before cancel/edit: the module-level queue survives; revocation must too.
    await act(async () => { root.unmount(); });
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => {
      if (mode === 'throw-cancel') hook.cancelMessage(itemId);
      else hook.editMessage(itemId);
    });
    await waitUntil(() => (db.prepare(`SELECT state FROM session_pending_steers WHERE session_id=? AND item_id=?`).get(id, itemId) as { state: string })?.state === 'withdrawn', 'steer withdrawn');

    let modelCalls = 0;
    t.mock.restoreAll();
    t.mock.method(globalThis, 'fetch', async () => { modelCalls++; return sseAnswer('不该执行'); });
    const late = await chatPOST(chatReq(id, '修改文件', { queueItemId: itemId }));
    assert.equal(late.status, 409, await late.clone().text());
    assert.equal((await late.json()).code, 'STEER_WITHDRAWN');
    assert.equal(fs.readFileSync(target, 'utf8'), 'KEEP_ME');
    assert.equal(modelCalls, 0);
    await act(async () => { root.unmount(); });
    clearQueue(id);
    clearSnapshot(id);
  }
  const startSessionId = 'r10-i18n-' + crypto.randomUUID().slice(0, 8);
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    if (String(input) === '/api/chat') return Response.json({ error: 'English technical detail', code: 'STEER_WITHDRAWN' }, { status: 409 });
    return Response.json({});
  });
  const { startStream } = await import('../../lib/stream-session-manager');
  await startStream({
    sessionId: startSessionId, content: '测试', clientMessageId: 'temp-' + crypto.randomUUID(),
    mode: 'code', model: 'test-model', providerId: 'p',
  } as Parameters<typeof startStream>[0]);
  const snap = getSnapshot(startSessionId);
  assert.equal(snap?.errorCode, 'streamError.steerWithdrawn');
  const zhPres = getChatErrorPresentation(JSON.stringify({ errorCode: snap?.errorCode }),
    (key, values) => translate('zh', key as never, values as never));
  const enPres = getChatErrorPresentation(JSON.stringify({ errorCode: snap?.errorCode }),
    (key, values) => translate('en', key as never, values as never));
  assert.equal(zhPres.text, '排队消息在开始前已撤回，未发送模型请求。');
  assert.equal(enPres.text, translate('en', 'streamError.steerWithdrawn'));
  assert.notEqual(zhPres.text, 'Queued message was withdrawn');
  clearSnapshot(startSessionId);
  t.mock.restoreAll();
});

test('#220 version swap at loadTodos blocks ordinary G and continuation C for main and helper with zero model calls', { timeout: 180_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const db = getDb();
  for (const table of ['agent_skills', 'cloud_skills', 'cloud_skill_versions', 'cloud_skill_uninstalls']) {
    db.exec(`DELETE FROM ${table}`);
  }
  const mainId = 'r10-220-main-' + crypto.randomUUID().slice(0, 8);
  const helperId = 'r10-220-helper-' + crypto.randomUUID().slice(0, 8);

  for (const skillScope of ['main', 'helper'] as const) {
    const pkg = `pkg-r10-220-${skillScope}-${crypto.randomUUID().slice(0, 6)}`;
    const cmd = `r10-cmd-${skillScope}-${crypto.randomUUID().slice(0, 6)}`;
    await installManagedSkill(pkg, cmd, 'R10_VERSION_ONE_BODY', 'r10-hash-v1-' + pkg);
    const v1VersionId = (db.prepare('SELECT active_version_id FROM cloud_skills WHERE skill_name=?').get(pkg) as { active_version_id: string }).active_version_id;
    await installManagedSkill(pkg, cmd, 'R10_VERSION_TWO_BODY', 'r10-hash-v2-' + pkg);
    const v2VersionId = (db.prepare('SELECT active_version_id FROM cloud_skills WHERE skill_name=?').get(pkg) as { active_version_id: string }).active_version_id;
    activateManagedSkillVersion(pkg, v1VersionId);

    saveAgentConfigs([
      { id: mainId, config: { description: { en: 'm' }, systemPrompt: '主', allowedTools: ['Task', 'Skill', 'Read'], defaultSkills: skillScope === 'main' ? [pkg] : [] }, subagents: [helperId] },
      { id: helperId, config: { description: { en: 'h' }, systemPrompt: '助', allowedTools: ['Skill', 'Read'], defaultSkills: skillScope === 'helper' ? [pkg] : [] } },
    ]);

    for (const kind of ['ordinary', 'continuation'] as const) {
      const sessionId = kind === 'ordinary' ? await makeSession(mainId) : (await makeCleanInterruptedParent(mainId)).id;
      let parentId = '';
      if (kind === 'continuation') {
        parentId = (db.prepare('SELECT generation_id FROM stream_generations WHERE session_id=? ORDER BY started_at DESC LIMIT 1').pluck().get(sessionId) as string);
        await freezeParentSkillDigest(sessionId, parentId, mainId);
      }
      const hit = installLoadTodosOnceBreakpoint(t, () => {
        activateManagedSkillVersion(pkg, v2VersionId);
      });
      let calls = 0;
      t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('绝不应发出的旧版正文请求'); });
      const res = kind === 'ordinary'
        ? await chatPOST(chatReq(sessionId, '执行技能任务'))
        : await continuePOST(continueReq(sessionId, parentId));
      if (res.status === 200) await waitCollect(sessionId);
      else await res.text();
      assert.equal(hit(), true, `${skillScope}/${kind}: breakpoint reached`);
      assert.equal(calls, 0, `${skillScope}/${kind}: swapped skill blocked before first model call`);
      t.mock.restoreAll();
      if (kind === 'continuation') {
        const claim = new ContinueClaimStore(db).getClaim(sessionId, parentId);
        assert.equal(claim?.status, 'rejected');
      }
      clearSnapshot(sessionId);
      activateManagedSkillVersion(pkg, v1VersionId);
    }
  }
});

test('#222 disable during prepare->snapshot, memory.bind, and after first request blocks Skill/Edit; unmounted helper default never false-409s', { timeout: 180_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const db = getDb();
  for (const table of ['agent_skills', 'cloud_skills', 'cloud_skill_versions', 'cloud_skill_uninstalls']) {
    db.exec(`DELETE FROM ${table}`);
  }
  const pkg = 'pkg-r10-222-' + crypto.randomUUID().slice(0, 6);
  const cmd = 'r10-skill-cmd';
  await installManagedSkill(pkg, cmd, 'R10_DISABLED_SKILL_BODY_MARKER', 'r10-hash-222');
  const mainId = 'r10-222-main-' + crypto.randomUUID().slice(0, 8);
  const helperId = 'r10-222-helper-' + crypto.randomUUID().slice(0, 8);
  saveAgentConfigs([
    { id: mainId, config: { description: { en: 'm' }, systemPrompt: '主', allowedTools: ['Skill', 'Read', 'Edit'], defaultSkills: [pkg] } },
    { id: helperId, config: { description: { en: 'h' }, systemPrompt: '助', allowedTools: ['Read'], defaultSkills: [pkg] } },
  ]);
  const settingKey = (db.prepare('SELECT setting_key FROM cloud_skills WHERE skill_name=?').get(pkg) as { setting_key: string }).setting_key;

  const { resolveSkillSnapshot } = await import('../../lib/skill-resolver');
  const skillSnap = await resolveSkillSnapshot({ cwd: process.env.ZERONE_DATA_DIR!, agentIds: [mainId], purpose: 'menu' });
  const explicitRow = (await skillSnap.viewFor(mainId, { enabledOnly: true })).skills.find(row => row.settingKey === settingKey)!;
  assert.ok(explicitRow?.skillSourceId, 'explicit invocation skill has sourceId');
  const explicit = { skillName: explicitRow.name, skillSourceId: explicitRow.skillSourceId };

  // Case A: disabled after prepareSkillQuery, before agent snapshot first read -> zero outbound.
  {
    const id = await makeSession(mainId);
    const origPrepare = db.prepare.bind(db);
    let hit = false;
    const raw = db as unknown as { prepare: (sql: string, ...args: unknown[]) => unknown };
    raw.prepare = function (sql: string, ...args: unknown[]) {
      if (!hit && sql.includes('agent_configs')) {
        hit = true;
        setAgentSkillEnabled(mainId, settingKey, false);
      }
      return (origPrepare as unknown as (sql: string, ...a: unknown[]) => unknown)(sql, ...args);
    };
    t.after(() => { Reflect.deleteProperty(db, 'prepare'); });
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('不应发出'); });
    const res = await chatPOST(chatReq(id, '使用技能', explicit));
    if (res.status === 200) await waitCollect(id);
    assert.equal(hit, true);
    assert.equal(calls, 0, 'disable before snapshot blocks first outbound');
    t.mock.restoreAll();
    Reflect.deleteProperty(db, 'prepare');
    clearSnapshot(id);
  }

  // Case B: disable during memory.bind -> zero outbound.
  {
    setAgentSkillEnabled(mainId, settingKey, true);
    const id = await makeSession(mainId);
    const { getMemoryService } = await import('../../lib/memory/service');
    const svc = await getMemoryService();
    const origBind = svc.bind.bind(svc);
    let hit = false;
    t.mock.method(svc, 'bind', async (...args: Parameters<typeof svc.bind>) => {
      if (!hit) {
        hit = true;
        setAgentSkillEnabled(mainId, settingKey, false);
      }
      return origBind(...args);
    });
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('不应发出'); });
    const res = await chatPOST(chatReq(id, '使用技能', explicit));
    if (res.status === 200) await waitCollect(id);
    assert.equal(hit, true, 'memory.bind breakpoint reached');
    assert.equal(calls, 0, 'disable during memory.bind blocks first outbound');
    t.mock.restoreAll();
    clearSnapshot(id);
  }

  // Case C: disable after first outbound returns Skill tool call -> Skill tool blocked, zero later outbound/Edit.
  {
    setAgentSkillEnabled(mainId, settingKey, true);
    const id = await makeSession(mainId);
    const target = path.join(process.env.ZERONE_DATA_DIR!, 'r10-222-after-first.txt');
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      calls++;
      if (calls === 1) {
        setAgentSkillEnabled(mainId, settingKey, false);
        return sseToolCall('Skill', { skill: cmd });
      }
      return sseToolCall('Write', { file_path: target, content: 'SHOULD_NOT_WRITE' });
    });
    const res = await chatPOST(chatReq(id, '调用技能后写文件'));
    assert.equal(res.status, 200, await res.clone().text());
    await waitCollect(id);
    assert.ok(calls <= 1, `disabled skill must block next model outbound, got ${calls} calls`);
    assert.equal(fs.existsSync(target), false);
    clearSnapshot(id);
    t.mock.restoreAll();
  }

  // Case D (P2 false-positive control): helper's Read-only mount excludes Skill; cross-process uninstall of its default skill mid-turn still completes 1 call.
  {
    const id = await makeSession(helperId);
    const hit = installLoadTodosOnceBreakpoint(t, () => {
      const code = `(async () => {
        const route = require('./src/app/api/skills/[name]/route.ts');
        const { NextRequest } = require('next/server');
        const params = { params: Promise.resolve({ name: ${JSON.stringify(pkg)} }) };
        const p = await route.GET(new NextRequest('http://localhost/api/skills/${pkg}'), params);
        const body = await p.json();
        const d = await route.DELETE(new NextRequest('http://localhost/api/skills/${pkg}?targetId=' + encodeURIComponent(body.targetId), { method: 'DELETE' }), params);
        require('./src/lib/db/index.ts').closeDb();
        if (d.status !== 200) process.exit(2);
        process.exit(0);
      })().catch(e => { console.error(e); process.exit(1); })`;
      const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
      delete env.ZERONE_TEST_DATA_DIR_OWNER_PID;
      const r = spawnSync(process.execPath, [
        './node_modules/tsx/dist/cli.mjs', '--import', './src/__tests__/unit/setup.ts', '--eval', code,
      ], { cwd: fileURLToPath(new URL('../../..', import.meta.url)), env, encoding: 'utf8', timeout: 30_000 });
      assert.equal(r.status, 0, r.stderr);
    });
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('helper 正常完成'); });
    const res = await chatPOST(chatReq(id, 'helper 正常对话'));
    assert.equal(res.status, 200, await res.clone().text());
    await waitCollect(id);
    assert.equal(hit(), true);
    assert.equal(calls, 1, 'uninstalling never-mounted helper skill must not block ordinary turn');
    assert.equal(db.prepare('SELECT business_outcome FROM stream_generations WHERE session_id=? ORDER BY started_at DESC LIMIT 1').pluck().get(id), 'completed');
    clearSnapshot(id);
  }
});

test('#224 subagent pre-tool guard blocks helper Write after helper skill uninstall at Task return and subagent Edit return', { timeout: 180_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { GET: preview, DELETE: del } = await import('../../app/api/skills/[name]/route');
  const db = getDb();
  for (const table of ['agent_skills', 'cloud_skills', 'cloud_skill_versions', 'cloud_skill_uninstalls']) {
    db.exec(`DELETE FROM ${table}`);
  }
  const uninstall = async (pkg: string) => {
    const params = { params: Promise.resolve({ name: pkg }) };
    const p = await preview(new NextRequest(`http://localhost/api/skills/${pkg}`), params);
    const body = await p.json() as { targetId: string };
    const d = await del(new NextRequest(`http://localhost/api/skills/${pkg}?targetId=${encodeURIComponent(body.targetId)}`, { method: 'DELETE' }), params);
    assert.equal(d.status, 200, await d.clone().text());
  };
  for (const point of ['task-return', 'subagent-tool'] as const) {
    for (const kind of ['ordinary', 'continuation'] as const) {
      const pkg = `pkg-r10-224-${point}-${kind}-${crypto.randomUUID().slice(0, 5)}`;
      await installManagedSkill(pkg, `cmd-224-${point}-${kind}`, 'R10_SUBAGENT_SKILL_BODY', 'r10-hash-224-' + pkg);
      const mainId = `r10-224-main-${point}-${kind}`;
      const helperId = `r10-224-helper-${point}-${kind}`;
      saveAgentConfigs([
        { id: mainId, config: { description: { en: 'm' }, systemPrompt: '主', allowedTools: ['Task', 'Read', 'Write'], defaultSkills: [] }, subagents: [helperId] },
        { id: helperId, config: { description: { en: 'h' }, systemPrompt: '助', allowedTools: ['Skill', 'Read', 'Write'], defaultSkills: [pkg] } },
      ]);
      const target = path.join(process.env.ZERONE_DATA_DIR!, `r10-224-${point}-${kind}-${crypto.randomUUID().slice(0, 6)}.txt`);
      const parent = kind === 'continuation' ? await makeCleanInterruptedParent(mainId) : null;
      if (parent) await freezeParentSkillDigest(parent.id, parent.parentGenerationId, mainId);
      const sessionId = parent?.id ?? await makeSession(mainId);
      let calls = 0;
      let uninstalled = false;
      t.mock.method(globalThis, 'fetch', async () => {
        calls++;
        if (calls === 1) {
          if (point === 'task-return' && !uninstalled) {
            await uninstall(pkg);
            uninstalled = true;
          }
          return sseToolCall('Task', { prompt: '写文件', description: 'write file', subagent_name: helperId });
        }
        if (calls === 2 && point === 'subagent-tool' && !uninstalled) {
          await uninstall(pkg);
          uninstalled = true;
        }
        if (calls === 2) return sseToolCall('Write', { file_path: target, content: 'SHOULD_NOT_EXIST' });
        return sseAnswer('收尾');
      });
      const res = parent
        ? await continuePOST(continueReq(sessionId, parent.parentGenerationId))
        : await chatPOST(chatReq(sessionId, '委派子专家写文件'));
      assert.equal(res.status, 200, await res.clone().text());
      await waitCollect(sessionId);
      assert.equal(uninstalled, true, `${point}/${kind}: uninstall triggered`);
      assert.equal(fs.existsSync(target), false, `${point}/${kind}: helper Write blocked after skill uninstall`);
      assert.ok(calls <= 3, `${point}/${kind}: later model outbound blocked, calls=${calls}`);
      if (parent) {
        const claim = new ContinueClaimStore(db).getClaim(sessionId, parent.parentGenerationId);
        assert.notEqual(claim?.reject_reason, 'bound_agent_config_changed');
      }
      clearSnapshot(sessionId);
      t.mock.restoreAll();
    }
  }
});

test('#226/#228 late delivered, withdrawn, and unrecorded queueItemId have zero side effects and preserve B config for continuation', { timeout: 180_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { POST: steerPOST } = await import('../../app/api/chat/steer/route');
  const { PATCH: patchSessionPOST } = await import('../../app/api/chat/sessions/[id]/route');
  const { POST: shutdownPOST } = await import('../../app/api/chat/shutdown/route');
  const db = getDb();
  const id = await makeSession();
  const cwd = process.env.ZERONE_DATA_DIR!;
  const uploadDir = path.join(cwd, '.zerone-uploads');
  const countUploads = () => fs.existsSync(uploadDir) ? fs.readdirSync(uploadDir).length : 0;
  const providerA = (db.prepare('SELECT provider_id FROM chat_sessions WHERE id=?').get(id) as { provider_id: string }).provider_id;
  const selA = 'sel-a-' + crypto.randomUUID().slice(0, 8);
  await patchSessionPOST(new NextRequest(`http://localhost/api/chat/sessions/${id}`, {
    method: 'PATCH', body: JSON.stringify({ provider_id: providerA, model: 'model-a', model_selection_id: selA }),
  }), { params: Promise.resolve({ id }) });

  const mkBody = (content: string, queueItemId: string) => ({
    session_id: id, clientMessageId: 'client-' + queueItemId,
    content, queueItemId, model: 'model-a', provider_id: providerA, model_selection_id: selA,
    files: [{ name: 'late.txt', type: 'text/plain', data: Buffer.from('hello').toString('base64') }],
  });
  let calls = 0;
  const urls: string[] = [];
  let mode: 'normal' | 'hangB' = 'normal';
  t.mock.method(globalThis, 'fetch', async (url: unknown, init?: RequestInit) => {
    calls++;
    urls.push(String(url));
    if (mode === 'hangB') {
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
        if (init?.signal?.aborted) onAbort();
        else init?.signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    return sseAnswer('正常答复');
  });

  // Deliver Q1 once (with its real /chat body so clientMessageId etc. are recorded).
  const q1 = 'q-delivered-' + crypto.randomUUID().slice(0, 6);
  setSessionRuntimeStatus(id, 'running');
  const s1 = await steerPOST(new NextRequest('http://localhost/api/chat/steer', { method: 'POST', body: JSON.stringify({ sessionId: id, itemId: q1 }) }));
  assert.deepEqual(await s1.json(), { pending: true });
  const q1Turn = await chatPOST(new NextRequest('http://localhost/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(mkBody('Q1', q1)),
  }));
  assert.equal(q1Turn.status, 200, await q1Turn.clone().text());
  await waitCollect(id);

  // Withdraw Q2.
  const q2 = 'q-withdrawn-' + crypto.randomUUID().slice(0, 6);
  setSessionRuntimeStatus(id, 'running');
  await steerPOST(new NextRequest('http://localhost/api/chat/steer', { method: 'POST', body: JSON.stringify({ sessionId: id, itemId: q2 }) }));
  await steerPOST(new NextRequest('http://localhost/api/chat/steer', { method: 'POST', body: JSON.stringify({ sessionId: id, itemId: q2, cancel: true }) }));

  // Start B on provider B / model b and clean-shutdown before first packet, draining normally.
  const providerB = createProvider({ name: 'r10-b-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only', base_url: 'https://r10b.invalid/v1' });
  const selB = 'sel-b-' + crypto.randomUUID().slice(0, 8);
  const patchRes = await patchSessionPOST(new NextRequest(`http://localhost/api/chat/sessions/${id}`, {
    method: 'PATCH', body: JSON.stringify({ provider_id: providerB.id, model: 'model-b', model_selection_id: selB }),
  }), { params: Promise.resolve({ id }) });
  assert.equal(patchRes.status, 200);
  mode = 'hangB';
  const beforeBCalls = calls;
  const bTurn = await chatPOST(chatReq(id, 'B 任务', { model: 'model-b', provider_id: providerB.id, model_selection_id: selB }));
  assert.equal(bTurn.status, 200, await bTurn.clone().text());
  await waitUntil(() => calls === beforeBCalls + 1, 'B first model request reached');
  const bGenerationId = (db.prepare('SELECT active_generation_id FROM stream_session_revisions WHERE session_id=?').pluck().get(id) as string);
  const token = 'r10-shutdown-' + crypto.randomUUID().slice(0, 8);
  process.env.ZERONE_CRON_SHUTDOWN_TOKEN = token;
  t.after(() => { delete process.env.ZERONE_CRON_SHUTDOWN_TOKEN; });
  const shutdown = await shutdownPOST(new Request('http://localhost/api/chat/shutdown', {
    method: 'POST', headers: { authorization: `Bearer ${token}` },
  }));
  assert.equal(shutdown.status, 200, await shutdown.clone().text());
  await waitCollect(id);
  resetShutdownGateForTests(); // simulate restarted process after shutdown drain
  mode = 'normal';

  const beforeSession = db.prepare('SELECT model, provider_id, model_selection_id FROM chat_sessions WHERE id=?').get(id) as Record<string, unknown>;
  assert.deepEqual(beforeSession, { model: 'model-b', provider_id: providerB.id, model_selection_id: selB });
  const beforeUploads = countUploads();
  const beforeLateCalls = calls;
  for (const [label, itemId] of [['delivered', q1], ['withdrawn', q2]] as const) {
    await new Promise(resolve => setTimeout(resolve, 20));
    const late = await chatPOST(new NextRequest('http://localhost/api/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(mkBody(`late-${label}`, itemId)),
    }));
    const lateBody = await late.json() as { code?: string; duplicate?: boolean };
    assert.ok(late.status === 200 || late.status === 409, `${label}: ${late.status} ${JSON.stringify(lateBody)}`);
    if (label === 'withdrawn') assert.equal(lateBody.code, 'STEER_WITHDRAWN');
    else assert.equal(lateBody.duplicate, true);
  }
  assert.deepEqual(db.prepare('SELECT model, provider_id, model_selection_id FROM chat_sessions WHERE id=?').get(id), beforeSession, 'late Q never reverts B config');
  assert.equal(countUploads(), beforeUploads, 'late Q never writes extra upload files');
  assert.equal(calls, beforeLateCalls, 'late Q never calls model');

  // Unrecorded queueItemId (never accepted by /steer) must also not run side effects late.
  const q4 = 'q-unrecorded-' + crypto.randomUUID().slice(0, 6);
  const late4 = await chatPOST(new NextRequest('http://localhost/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...mkBody('late-unrecorded', q4), userPromptAppend: 'The following message is supplemental information from the user.' }),
  }));
  const late4Body = await late4.json() as { code?: string; started?: boolean };
  assert.equal(calls, beforeLateCalls, `unrecorded q4 must not call model: status=${late4.status} body=${JSON.stringify(late4Body)}`);
  assert.equal(countUploads(), beforeUploads, `unrecorded q4 never writes uploads: status=${late4.status} body=${JSON.stringify(late4Body)}`);
  assert.deepEqual(db.prepare('SELECT model, provider_id, model_selection_id FROM chat_sessions WHERE id=?').get(id), beforeSession);

  // Control without late Q also continues B normally once.
  const controlParent = await makeCleanInterruptedParent();
  const ctrl = await continuePOST(continueReq(controlParent.id, controlParent.parentGenerationId));
  assert.equal(ctrl.status, 200, await ctrl.clone().text());
  await waitCollect(controlParent.id);

  // Continue interrupted B once and confirm B provider/config preserved.
  const cont = await continuePOST(continueReq(id, bGenerationId));
  const contBody = await cont.json() as { code?: string; started?: boolean; generationId?: string };
  assert.equal(cont.status, 200, JSON.stringify(contBody));
  assert.equal(contBody.started, true);
  await waitCollect(id);
  assert.equal(calls, beforeLateCalls + 2, 'one model call for control C and one for B C');
  assert.ok(urls.some(u => u.startsWith('https://r10b.invalid/v1')), `B continuation hit B provider: ${urls.join(',')}`);
  assert.deepEqual(db.prepare('SELECT model, provider_id, model_selection_id FROM chat_sessions WHERE id=?').get(id), beforeSession);
  clearSnapshot(id);
});

test('#230 read-only claim response re-reads consistent claim+child state when claim advances mid-read', { timeout: 60_000 }, async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const db = getDb();
  const parent = await makeCleanInterruptedParent();
  const proto = ContinueClaimStore.prototype;
  const origGetClaim = proto.getClaim;
  let calls = 0;
  let preparing = false;
  t.mock.method(proto, 'getClaim', function (this: ContinueClaimStore, sessionId: string, parentGenerationId: string) {
    const result = origGetClaim.call(this, sessionId, parentGenerationId);
    if (sessionId !== parent.id || parentGenerationId !== parent.parentGenerationId || preparing) return result;
    calls++;
    if (calls === 1 && !result) {
      // Claim appears after caller's first read returned null.
      preparing = true;
      try {
        new ContinueClaimStore(db).prepareManualClaim({
          sessionId: parent.id, parentGenerationId: parent.parentGenerationId,
        });
      } finally { preparing = false; }
      return undefined;
    }
    if (calls === 2 && result?.status === 'claimed') {
      // Handoff advances right after this stale object was materialized.
      const stale = result;
      db.prepare(`UPDATE session_continue_claims SET status='completed', dispatch_attempts=1, updated_at=updated_at+10
        WHERE session_id=? AND parent_generation_id=?`).run(parent.id, parent.parentGenerationId);
      db.prepare(`UPDATE stream_generations SET business_outcome='completed' WHERE session_id=? AND generation_id=?`)
        .run(parent.id, stale.child_generation_id!);
      return stale;
    }
    return result;
  });
  const res = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const body = await res.json() as { claim?: { status?: string }; inProgress?: boolean; childBusinessOutcome?: string };
  const latest = new ContinueClaimStore(db).getClaim(parent.id, parent.parentGenerationId);
  assert.equal(latest?.status, 'completed');
  assert.equal(body.claim?.status, 'completed', JSON.stringify(body));
  assert.ok(body.inProgress === undefined || typeof body.inProgress === 'boolean');
  t.mock.restoreAll();
  clearSnapshot(parent.id);
});
