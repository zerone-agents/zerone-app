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
  saveAgentConfigs, getSetting, setSetting,
} from '../../lib/db';
import { ContinueClaimStore } from '../../lib/db/continue-claims';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { getPendingCollect } from '../../lib/pending-collects';
import { getStreamRegistry } from '../../lib/stream-registry';
import { stopMemoryService } from '../../lib/memory/service';
import { useMessageQueue } from '../../hooks/useMessageQueue';
import { clearQueue, getQueue } from '../../lib/message-queue';
import { resolveSessionSkills } from '../../lib/agent-client/skill-adapter';
import { computeResolvedSkillsDigest, resolveSkillSubagentIds } from '../../lib/agent-client/skill-binding-digest';
import { resolveAgentRuntimeSnapshot } from '../../lib/agent-runtime-snapshot';
import { clearSnapshot, getSnapshot } from '../../lib/stream-session-manager';
import { getChatErrorPresentation } from '../../lib/chat-error-display';
import { translate } from '../../i18n';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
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

function crossProcessInterrupt(sessionId: string): void {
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
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.ZERONE_TEST_DATA_DIR_OWNER_PID;
  const result = spawnSync(process.execPath, [
    './node_modules/tsx/dist/cli.mjs', '--import', './src/__tests__/unit/setup.ts', '--eval', code,
  ], { cwd: repoRoot, env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(result.status, 0, result.stderr);
  const line = result.stdout.split('\n').find(l => l.startsWith('RESULT:'));
  assert.ok(line, result.stdout);
}

async function makeCleanInterruptedParent(agentId = ''): Promise<{ id: string; parentGenerationId: string; providerId: string }> {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const provider = createProvider({
    name: 'e9-' + crypto.randomUUID(), protocol: 'openai',
    api_key: 'test-only', base_url: 'https://e9.invalid/v1',
  });
  const cwd = process.env.ZERONE_DATA_DIR!;
  const { id } = createSession('e9 parent', 'test-model', undefined, cwd);
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=?, agent_id=? WHERE id=?')
    .run(provider.id, 'test-model', cwd, agentId, id);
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

test.after(async () => {
  getStreamRegistry().dispose();
  await stopMemoryService();
  closeDb();
});

test('#201 active continuation sets running atomically, accepts steer; unaccepted steer restores retryable queue item', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { POST: steerPOST } = await import('../../app/api/chat/steer/route');
  const db = getDb();
  const parent = await makeCleanInterruptedParent();
  let modelCalls = 0;
  let requestStarted = false;
  let releaseResponse!: () => void;
  const gate = new Promise<void>(resolve => { releaseResponse = resolve; });
  t.mock.method(globalThis, 'fetch', async () => {
    modelCalls++;
    requestStarted = true;
    await gate;
    return sseAnswer('C收到插话后的答复');
  });
  const res = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  assert.equal(res.status, 200, await res.clone().text());
  await waitUntil(() => requestStarted, 'C outbound request started');
  assert.equal(db.prepare('SELECT runtime_status FROM chat_sessions WHERE id=?').pluck().get(parent.id), 'running');
  assert.equal(getStreamRegistry().getSnapshot(parent.id)?.phase, 'active');

  const steerRes = await steerPOST(new NextRequest('http://localhost/api/chat/steer', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: parent.id, itemId: 'C-instruction-1' }),
  }));
  assert.equal(steerRes.status, 200);
  assert.deepEqual(await steerRes.json(), { pending: true });
  assert.deepEqual(new ContinueClaimStore(db).listPendingSteers(parent.id).map(row => row.item_id), ['C-instruction-1']);

  crossProcessInterrupt(parent.id);
  releaseResponse();
  await waitCollect(parent.id);
  await waitUntil(() => db.prepare('SELECT count(*) FROM session_runtime_locks WHERE session_id=?').pluck().get(parent.id) === 0,
    'C lock released after cross-process stop');
  const beforeRetryCalls = modelCalls;
  const blockedRetry = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  assert.equal(blockedRetry.status, 409);
  assert.equal((await blockedRetry.json()).code, 'PARENT_STEER_PENDING_MANUAL_REQUIRED');
  assert.equal(modelCalls, beforeRetryCalls, 'no new model request while instruction unhandled');
  t.mock.restoreAll();

  // Hook side: pending:false response must clear steerOrder so item remains ordinary retryable FIFO.
  const hookSession = 'e9-hook-' + crypto.randomUUID();
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value: new EventTarget(), configurable: true });
  t.after(() => {
    clearQueue(hookSession);
    if (prevWindow) Object.defineProperty(globalThis, 'window', prevWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ pending: false }));
  let hookState!: ReturnType<typeof useMessageQueue>;
  function Harness() {
    const q = useMessageQueue(hookSession);
    useEffect(() => { hookState = q; }, [q]);
    return null;
  }
  let root!: ReactTestRenderer;
  await act(async () => { root = create(createElement(Harness)); });
  let itemId = '';
  await act(async () => {
    itemId = hookState.enqueue({ content: '待重试指令', sessionId: undefined } as never);
  });
  await act(async () => { await hookState.steerQueuedMessage(itemId); });
  const item = getQueue(hookSession).find(entry => entry.id === itemId);
  assert.ok(item);
  assert.equal(item.steerOrder, undefined, 'rejected steer is no longer presented as steering');
  await act(async () => { root.unmount(); });

  // Ordinary running G control: /steer still persists and returns pending:true.
  const ordinary = createSession('e9 G', 'test-model', undefined, process.env.ZERONE_DATA_DIR!).id;
  const gen = crypto.randomUUID();
  new StreamGenerationStore(db).registerStreamGeneration(ordinary, gen, Date.now(), {
    clientMessageId: 'temp-' + crypto.randomUUID(), content: 'G',
  }, { originKind: 'interactive' });
  db.prepare("UPDATE chat_sessions SET runtime_status='running' WHERE id=?").run(ordinary);
  const gSteer = await steerPOST(new NextRequest('http://localhost/api/chat/steer', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: ordinary, itemId: 'G-item' }),
  }));
  assert.deepEqual(await gSteer.json(), { pending: true });
});

test('#204 lost-200 replay of delivered queueItemId and late send of withdrawn item never re-execute', async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const db = getDb();
  const cwd = process.env.ZERONE_DATA_DIR!;
  const targetFile = path.join(cwd, `e9-replay-${crypto.randomUUID()}.txt`);
  fs.writeFileSync(targetFile, '');
  const provider = createProvider({ name: 'e9-r-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only', base_url: 'https://e9.invalid/v1' });
  const session = createSession('e9 replay', 'test-model', undefined, cwd).id;
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, 'test-model', cwd, session);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    if (calls % 2 === 1) {
      const current = fs.readFileSync(targetFile, 'utf8');
      return sseToolCall('Edit', { file_path: targetFile, old_string: current, new_string: current + 'X' });
    }
    return sseAnswer('写入完成');
  });
  const claims = new ContinueClaimStore(db);
  assert.equal(claims.acceptPendingSteer(session, 'Q-delivered', null), true);
  const first = await chatPOST(chatReq(session, '追加X', { queueItemId: 'Q-delivered' }));
  assert.equal(first.status, 200, await first.clone().text());
  await waitCollect(session);
  assert.equal(fs.readFileSync(targetFile, 'utf8'), 'X', 'original delivery wrote once');
  assert.equal(claims.listPendingSteers(session).length, 0, 'Q marked delivered');
  const generationCount = db.prepare('SELECT count(*) FROM stream_generations WHERE session_id=?').pluck().get(session) as number;
  const callsAfterFirst = calls;

  // Simulate lost HTTP 200 and queue auto-resend with same queueItemId + new clientMessageId.
  const replay = await chatPOST(chatReq(session, '追加X', { queueItemId: 'Q-delivered' }));
  assert.equal(replay.status, 200, await replay.clone().text());
  const replayBody = await replay.json();
  assert.equal(replayBody.alreadyDelivered, true);
  assert.equal(replayBody.duplicate, true);
  assert.equal(fs.readFileSync(targetFile, 'utf8'), 'X');
  assert.equal(calls, callsAfterFirst, 'replay starts zero new model calls');
  assert.equal(db.prepare('SELECT count(*) FROM stream_generations WHERE session_id=?').pluck().get(session), generationCount);

  // Withdrawn before start: late /chat is refused explicitly, zero writes.
  assert.equal(claims.acceptPendingSteer(session, 'Q-withdrawn', null), true);
  assert.ok(claims.withdrawPendingSteer(session, 'Q-withdrawn'));
  const late = await chatPOST(chatReq(session, '追加X', { queueItemId: 'Q-withdrawn' }));
  assert.equal(late.status, 409);
  const lateBody = await late.json();
  assert.equal(lateBody.code, 'STEER_WITHDRAWN');
  assert.equal(lateBody.withdrawn, true);
  assert.equal(fs.readFileSync(targetFile, 'utf8'), 'X');
  assert.equal(calls, callsAfterFirst);

  // Ordinary FIFO item without a steer row still starts and writes once.
  const normal = await chatPOST(chatReq(session, '普通FIFO写一次', { queueItemId: 'Q-ordinary-no-row' }));
  assert.equal(normal.status, 200, await normal.clone().text());
  await waitCollect(session);
  assert.equal(fs.readFileSync(targetFile, 'utf8'), 'XX', 'ordinary unsteered FIFO item executes once');
});

test('#202 Task and MultiTask child Edit tools re-check lifecycle and bound config after first helper request', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { PATCH: patchSession } = await import('../../app/api/chat/sessions/[id]/route');
  const previousSkip = getSetting('dangerously_skip_permissions');
  setSetting('dangerously_skip_permissions', 'true');
  t.after(() => { setSetting('dangerously_skip_permissions', previousSkip ?? 'false'); });

  const helperId = 'e9-helper-' + crypto.randomUUID().slice(0, 8);
  const mainId = 'e9-main-' + crypto.randomUUID().slice(0, 8);
  saveAgentConfigs([
    {
      id: mainId,
      config: { description: { en: 'main' }, systemPrompt: '主专家', allowedTools: ['Task', 'MultiTask', 'Edit'], permissionMode: 'bypassPermissions' },
      subagents: [helperId],
    },
    {
      id: helperId,
      config: { description: { en: 'helper' }, systemPrompt: '助手', allowedTools: ['Edit'], permissionMode: 'bypassPermissions' },
    },
  ]);

  for (const delegateTool of ['Task', 'MultiTask'] as const) {
    for (const mode of ['control', 'archive', 'base_url'] as const) {
      const targetFile = path.join(process.env.ZERONE_DATA_DIR!, `e9-sub-${delegateTool}-${mode}-${crypto.randomUUID()}.txt`);
      fs.writeFileSync(targetFile, 'ORIGINAL');
      const parent = await makeCleanInterruptedParent(mainId);
      const args = delegateTool === 'Task'
        ? { prompt: 'edit file', description: 'edit once', subagent_type: 'General', subagent_name: helperId }
        : { tasks: [{ description: 'edit once', prompt: 'edit file', subagent_type: 'General', subagent_name: helperId }] };
      let calls = 0;
      let helperRequestStarted = false;
      let releaseHelper!: () => void;
      const gate = new Promise<void>(resolve => { releaseHelper = resolve; });
      t.mock.method(globalThis, 'fetch', async () => {
        calls++;
        if (calls === 1) return sseToolCall(delegateTool, args);
        if (calls === 2) {
          helperRequestStarted = true;
          await gate;
          return sseToolCall('Edit', { file_path: targetFile, old_string: 'ORIGINAL', new_string: 'CHANGED' });
        }
        return sseAnswer('子任务总结');
      });

      const res = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
      assert.equal(res.status, 200, `${delegateTool}/${mode}: ${await res.clone().text()}`);
      await waitUntil(() => helperRequestStarted, `${delegateTool}/${mode}: helper first model request started`);
      if (mode === 'archive') {
        const patch = await patchSession(new NextRequest(`http://localhost/api/chat/sessions/${parent.id}`, {
          method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'archived' }),
        }), { params: Promise.resolve({ id: parent.id }) });
        assert.equal(patch.status, 200);
      } else if (mode === 'base_url') {
        getDb().prepare('UPDATE api_providers SET base_url=? WHERE id=?').run('https://drifted-e9.invalid/v1', parent.providerId);
      }
      releaseHelper();
      await waitUntil(() => {
        const child = getDb().prepare(`SELECT terminal_seq FROM stream_generations
          WHERE session_id=? AND origin_kind='continuation' ORDER BY started_at DESC LIMIT 1`).get(parent.id) as { terminal_seq: number | null } | undefined;
        const locks = getDb().prepare('SELECT count(*) FROM session_runtime_locks WHERE session_id=?').pluck().get(parent.id) as number;
        return child?.terminal_seq !== null && child?.terminal_seq !== undefined && locks === 0 && !getPendingCollect(parent.id);
      }, `${delegateTool}/${mode}: continuation settled`);
      assert.equal(fs.readFileSync(targetFile, 'utf8'), mode === 'control' ? 'CHANGED' : 'ORIGINAL',
        `${delegateTool}/${mode}: file side effect`);
      if (mode !== 'control') assert.equal(calls, 2, `${delegateTool}/${mode}: blocked tool_result does not yield a further HTTP call`);
      t.mock.restoreAll();
    }
  }
});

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
    const payload = await res.json() as { success: boolean; skipped?: boolean };
    assert.equal(payload.success, true);
    assert.notEqual(payload.skipped, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function uninstallViaRoute(name: string) {
  const { GET: preview, DELETE: del } = await import('../../app/api/skills/[name]/route');
  const params = { params: Promise.resolve({ name }) };
  const p = await preview(new NextRequest(`http://localhost/api/skills/${name}`), params);
  assert.equal(p.status, 200);
  const body = await p.json() as { targetId: string };
  const res = await del(new NextRequest(`http://localhost/api/skills/${name}?targetId=${encodeURIComponent(body.targetId)}`, { method: 'DELETE' }), params);
  assert.equal(res.status, 200, await res.clone().text());
}

async function freezeParentSkillDigest(sessionId: string, parentGenerationId: string, agentId: string) {
  const db = getDb();
  const snapshot = resolveAgentRuntimeSnapshot(db, agentId).runtimeConfig;
  const subagentIds = resolveSkillSubagentIds(snapshot, agentId);
  const skills = await resolveSessionSkills({ cwd: process.env.ZERONE_DATA_DIR!, mainAgentId: agentId, subagentIds });
  const digest = computeResolvedSkillsDigest({
    mainSkills: skills.mainSkills, skillsForSubagent: id => skills.skillsForSubagent(id), subagentIds,
  });
  db.prepare('UPDATE stream_generations SET bound_skill_digest=? WHERE session_id=? AND generation_id=?')
    .run(digest, sessionId, parentGenerationId);
  return digest;
}

test('#205/#210 skill digest follows actual mounted managed content/version/commands; uninstall blocks continue, unreferenced allowed', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const db = getDb();
  for (const table of ['agent_skills', 'cloud_skills', 'cloud_skill_versions', 'cloud_skill_uninstalls']) {
    db.exec(`DELETE FROM ${table}`);
  }
  const mainId = 'e9-skill-main-' + crypto.randomUUID().slice(0, 8);
  const helperId = 'e9-skill-helper-' + crypto.randomUUID().slice(0, 8);
  const otherId = 'e9-skill-other-' + crypto.randomUUID().slice(0, 8);
  const helperPkg = 'pkg-e9-helper-' + crypto.randomUUID().slice(0, 8);
  const otherPkg = 'pkg-e9-other-' + crypto.randomUUID().slice(0, 8);
  await installManagedSkill(helperPkg, 'e9-helper-cmd', 'V1_BODY', 'hash-v1');
  await installManagedSkill(otherPkg, 'e9-other-cmd', 'OTHER_V1', 'hash-other-1');
  saveAgentConfigs([
    {
      id: mainId,
      config: { description: { en: 'main' }, systemPrompt: '主', allowedTools: ['Task', 'Skill'], defaultSkills: [] },
      subagents: [helperId],
    },
    {
      id: helperId,
      config: { description: { en: 'helper' }, systemPrompt: '助', allowedTools: ['Skill'], defaultSkills: [helperPkg] },
    },
    {
      id: otherId,
      config: { description: { en: 'other' }, systemPrompt: '无关', allowedTools: ['Skill'], defaultSkills: [otherPkg] },
    },
  ]);

  // 1. Helper managed skill uninstalled via preview+DELETE -> continue refused before any model call.
  const helperCase = await makeCleanInterruptedParent(mainId);
  await freezeParentSkillDigest(helperCase.id, helperCase.parentGenerationId, mainId);
  await uninstallViaRoute(helperPkg);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('不该续跑'); });
  const refused = await continuePOST(continueReq(helperCase.id, helperCase.parentGenerationId));
  assert.equal(refused.status, 409, await refused.clone().text());
  assert.equal((await refused.json()).code, 'BOUND_AGENT_CONFIG_CHANGED');
  assert.equal(calls, 0, 'zero model calls after mounted helper skill uninstalled');
  t.mock.restoreAll();

  // 2. Version commit changes commands/content -> digest changes and continue refused.
  const versionPkg = 'pkg-e9-ver-' + crypto.randomUUID().slice(0, 8);
  await installManagedSkill(versionPkg, 'e9-v1-cmd', 'VERSION_ONE', 'ver-hash-1');
  const mainOnlyId = 'e9-skill-main-only-' + crypto.randomUUID().slice(0, 8);
  saveAgentConfigs([
    { id: mainOnlyId, config: { description: { en: 'm' }, systemPrompt: '主', allowedTools: ['Skill'], defaultSkills: [versionPkg] } },
  ]);
  const verCase = await makeCleanInterruptedParent(mainOnlyId);
  const beforeVer = await freezeParentSkillDigest(verCase.id, verCase.parentGenerationId, mainOnlyId);
  await installManagedSkill(versionPkg, 'e9-v2-cmd', 'VERSION_TWO_CHANGED', 'ver-hash-2');
  const snapshotAfter = resolveAgentRuntimeSnapshot(db, mainOnlyId).runtimeConfig;
  const subIdsAfter = resolveSkillSubagentIds(snapshotAfter, mainOnlyId);
  const skillsAfter = await resolveSessionSkills({ cwd: process.env.ZERONE_DATA_DIR!, mainAgentId: mainOnlyId, subagentIds: subIdsAfter });
  const afterVer = computeResolvedSkillsDigest({
    mainSkills: skillsAfter.mainSkills, skillsForSubagent: id => skillsAfter.skillsForSubagent(id), subagentIds: subIdsAfter,
  });
  assert.notEqual(afterVer, beforeVer, 'version/command/content commit changes mounted skill digest');
  const verRefused = await continuePOST(continueReq(verCase.id, verCase.parentGenerationId));
  assert.equal(verRefused.status, 409, await verRefused.clone().text());
  assert.equal((await verRefused.json()).code, 'BOUND_AGENT_CONFIG_CHANGED');

  // 3. Main expert's own mounted managed skill uninstall also refused.
  const mainPkg = 'pkg-e9-main-' + crypto.randomUUID().slice(0, 8);
  await installManagedSkill(mainPkg, 'e9-main-cmd', 'MAIN_SKILL_BODY', 'main-hash-1');
  const mainOwnerId = 'e9-skill-main-owner-' + crypto.randomUUID().slice(0, 8);
  saveAgentConfigs([{ id: mainOwnerId, config: { description: { en: 'm' }, systemPrompt: '主', allowedTools: ['Skill'], defaultSkills: [mainPkg] } }]);
  const mainCase = await makeCleanInterruptedParent(mainOwnerId);
  await freezeParentSkillDigest(mainCase.id, mainCase.parentGenerationId, mainOwnerId);
  await uninstallViaRoute(mainPkg);
  const mainRefused = await continuePOST(continueReq(mainCase.id, mainCase.parentGenerationId));
  assert.equal(mainRefused.status, 409, await mainRefused.clone().text());
  assert.equal((await mainRefused.json()).code, 'BOUND_AGENT_CONFIG_CHANGED');
  assert.equal(calls, 0, 'uninstall refusals made zero outbound model requests');

  // 4. Unreferenced expert's skill uninstall does not change digest and continue still works.
  const unrefCase = await makeCleanInterruptedParent(mainId);
  // Note otherId is not referenced by mainId's subagents (only helperId is).
  const unchangedBefore = await freezeParentSkillDigest(unrefCase.id, unrefCase.parentGenerationId, mainId);
  await uninstallViaRoute(otherPkg);
  const unchangedAfter = await freezeParentSkillDigest(unrefCase.id, unrefCase.parentGenerationId, mainId);
  assert.equal(unchangedAfter, unchangedBefore, 'unreferenced expert skill does not alter main binding digest');
  t.mock.method(globalThis, 'fetch', async () => sseAnswer('未引用专家卸载后正常续跑'));
  const unrefContinue = await continuePOST(continueReq(unrefCase.id, unrefCase.parentGenerationId));
  assert.equal(unrefContinue.status, 200, await unrefContinue.clone().text());
  await waitCollect(unrefCase.id);
  t.mock.restoreAll();
});

test('#207 CAS miss on stale claimed snapshot preserves read-only allowFinalize and returns inProgress holder state', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const db = getDb();
  const claims = new ContinueClaimStore(db);
  // Older clean-interrupted A so latest generation is a different row; trigger pre-lock stale branch.
  const parent = await makeCleanInterruptedParent();
  const child = crypto.randomUUID();
  const now = Date.now();
  db.prepare(`INSERT INTO stream_generations(session_id, generation_id, state, started_at, origin_kind, business_outcome, continuable)
    VALUES (?, ?, 'running', ?, 'continuation', 'running', 0)`).run(parent.id, child, now);
  const lockId = 'holder-live-' + crypto.randomUUID();
  const expiresUtc = new Date(now + 60_000).toISOString().replace('T', ' ').slice(0, 19);
  db.prepare(`INSERT INTO session_runtime_locks(session_id, lock_id, owner, expires_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(parent.id, lockId, `process:${process.pid}:live-holder`, expiresUtc, new Date(now).toISOString(), new Date(now).toISOString());
  db.prepare('UPDATE stream_generations SET holder_lock_id=? WHERE session_id=? AND generation_id=?').run(lockId, parent.id, child);
  db.prepare(`INSERT INTO session_continue_claims(session_id, parent_generation_id, chain_id, owner_prompt_id, reason, armed_at, expires_at, status, child_generation_id, updated_at, owner)
    VALUES (?, ?, ?, ?, 'manual', ?, ?, 'claimed', ?, ?, ?)`)
    .run(parent.id, parent.parentGenerationId, crypto.randomUUID(), crypto.randomUUID(), now, now + 60_000, child, now, 'process:2147483000:exited-claimer');

  // Make pre-lock branch see concurrentClaim only after initial read, and latest != parent.
  const newer = crypto.randomUUID();
  new StreamGenerationStore(db).registerStreamGeneration(parent.id, newer, now + 10, {
    clientMessageId: 'temp-' + newer, content: 'newer G',
  }, { originKind: 'interactive' });
  // Active generation newer would make hasPendingSteer false; branch requires !existingBeforeLock.
  const originalGetClaim = claims.getClaim.bind(claims);
  let firstGet = true;
  t.mock.method(ContinueClaimStore.prototype, 'getClaim', function(this: ContinueClaimStore, s: string, p: string) {
    if (s === parent.id && p === parent.parentGenerationId && firstGet) {
      firstGet = false;
      return undefined;
    }
    return originalGetClaim(s, p);
  });
  // Interleave C claimed -> dispatched right before the CAS UPDATE runs.
  const originalReject = ContinueClaimStore.prototype.rejectClaimIfCurrent;
  t.mock.method(ContinueClaimStore.prototype, 'rejectClaimIfCurrent', function(
    this: ContinueClaimStore, s: string, p: string, expected: { owner: string | null; childGenerationId: string | null }, reason: string,
  ) {
    if (s === parent.id && p === parent.parentGenerationId) {
      db.prepare("UPDATE session_continue_claims SET status='dispatched', dispatcher=?, updated_at=? WHERE session_id=? AND parent_generation_id=?")
        .run(`process:${process.pid}:dispatcher`, Date.now(), s, p);
    }
    return originalReject.call(this, s, p, expected, reason);
  });

  const res = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const body = await res.json() as Record<string, unknown>;
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.inProgress, true);
  assert.notEqual(body.code, 'CONTINUE_CHILD_HOLDER_UNVERIFIED_MANUAL_REQUIRED');
});

test('#212 stopped stale preparation CAS cannot rewrite completed C or break later retries', async () => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { POST: interruptPOST } = await import('../../app/api/chat/interrupt/route');
  const db = getDb();
  const claims = new ContinueClaimStore(db);
  const parent = await makeCleanInterruptedParent();
  // Stale request 甲's preparation + initial claim before 乙 takes over.
  claims.beginPreparation(parent.id, parent.parentGenerationId, 'prep-甲-stale');
  const initial = claims.prepareManualClaim({ sessionId: parent.id, parentGenerationId: parent.parentGenerationId, preparationId: 'prep-甲-stale' });
  assert.equal(initial.claim.status, 'claimed');
  claims.adoptClaimPreparation(parent.id, parent.parentGenerationId, 'prep-乙-live');

  // Seal a completed child C directly (same durable evidence path as #387) and complete claim.
  const childId = initial.claim.child_generation_id!;
  db.prepare("UPDATE session_continue_claims SET status='dispatched', dispatcher=? WHERE session_id=? AND parent_generation_id=?")
    .run('process:' + process.pid + ':yi', parent.id, parent.parentGenerationId);
  const runtime = await createAppSessionRuntime(parent.id, childId);
  const binding = { appSessionId: parent.id, sessionId: runtime.agentOptions.sessionId!, rootSessionId: runtime.agentOptions.sessionId! };
  try {
    await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator, binding,
      { role: 'assistant', content: [{ type: 'text', text: '乙续跑 C 已完整答复' }] }, true));
  } finally { await runtime.close(); }
  new StreamGenerationStore(db).recordStreamEndEvidence(parent.id, childId, 'completed');
  db.prepare("UPDATE session_continue_claims SET status='completed', preparation_id='prep-乙-live', updated_at=? WHERE session_id=? AND parent_generation_id=?")
    .run(Date.now(), parent.id, parent.parentGenerationId);

  // Interrupt targets only the lingering preparation (no active targetGenerationId).
  const interruptRes = await interruptPOST(new NextRequest('http://localhost/api/chat/interrupt', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: parent.id }),
  }));
  assert.ok([200, 409].includes(interruptRes.status), String(interruptRes.status));
  assert.equal(claims.isPreparationStopped(parent.id, 'prep-甲-stale'), true);

  // Direct CAS guard: stale stopped prep cannot rewrite the completed claim.
  const direct = claims.rejectClaimForStoppedPreparation(parent.id, parent.parentGenerationId, 'prep-甲-stale');
  assert.equal(direct.rejected, false);
  assert.equal(direct.claim?.status, 'completed');
  assert.equal(direct.claim?.reject_reason ?? null, null);

  // Query / retry repeatedly observes handedOff C and never CONTINUE_STOPPED_BEFORE_START.
  for (let i = 0; i < 2; i++) {
    const res = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
    const body = await res.json() as Record<string, unknown>;
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.handedOff, true, JSON.stringify(body));
    assert.notEqual(body.code, 'CONTINUE_STOPPED_BEFORE_START');
  }
  const claimRow = claims.getClaim(parent.id, parent.parentGenerationId)!;
  assert.equal(claimRow.status, 'completed');
  assert.notEqual(claimRow.reject_reason, 'stop_requested');
});

test('#208 startStream preserves three binding/stop 409 codes and renders Chinese/English i18n', async t => {
  const cases = [
    ['BOUND_AGENT_CONFIG_CHANGED', '专家配置在请求开始前发生变化，请重试。', 'Expert configuration changed before the request started. Please retry.'],
    ['BOUND_PROVIDER_CONFIG_CHANGED', '提供方配置在请求开始前发生变化，请重试。', 'Provider configuration changed before the request started. Please retry.'],
    ['CHAT_STOPPED_BEFORE_START', '消息在开始前已停止，未发送模型请求。', 'The message was stopped before it started. No model request was sent.'],
  ] as const;
  for (const [code, zhText, enText] of cases) {
    const sessionId = 'e9-i18n-' + code + '-' + crypto.randomUUID().slice(0, 8);
    t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
      const url = String(input);
      if (url === '/api/chat') return Response.json({ error: 'English technical detail', code }, { status: 409 });
      return Response.json({});
    });
    const { startStream } = await import('../../lib/stream-session-manager');
    await startStream({
      sessionId, content: '测试', clientMessageId: 'temp-' + crypto.randomUUID(),
      mode: 'code', model: 'test-model', providerId: 'p',
    } as Parameters<typeof startStream>[0]);
    const snapshot = getSnapshot(sessionId);
    assert.ok(snapshot, code);
    const expectedKey = {
      BOUND_AGENT_CONFIG_CHANGED: 'streamError.boundAgentConfigChanged',
      BOUND_PROVIDER_CONFIG_CHANGED: 'streamError.boundProviderConfigChanged',
      CHAT_STOPPED_BEFORE_START: 'streamError.chatStoppedBeforeStart',
    }[code];
    assert.equal(snapshot.errorCode, expectedKey);
    assert.equal(snapshot.errorParams, null);
    const zhPres = getChatErrorPresentation(JSON.stringify({ errorCode: snapshot.errorCode, errorParams: snapshot.errorParams }),
      (key, values) => translate('zh', key as never, values as never));
    const enPres = getChatErrorPresentation(JSON.stringify({ errorCode: snapshot.errorCode, errorParams: snapshot.errorParams }),
      (key, values) => translate('en', key as never, values as never));
    assert.equal(zhPres.text, zhText);
    assert.equal(enPres.text, enText);
    assert.ok(!zhPres.text.includes('English technical detail'));
    clearSnapshot(sessionId);
    t.mock.restoreAll();
  }
});
