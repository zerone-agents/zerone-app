import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import Database from 'better-sqlite3';
import * as skillResolver from '../../lib/skill-resolver';
import { createAgent } from '@zerone-agent/agent-sdk';
import { NextRequest } from 'next/server';
import * as attachments from '../../app/api/chat/_file-attachments';
import { clearQueue, enqueueMessage, steerMessage } from '../../lib/message-queue';
import { buildBadgeAppend } from '../../lib/message-input-logic';
import { registerSendFn, unregisterSendFn, tryDrainNow, STEER_MESSAGE_PROMPT } from '../../lib/queue-drainer';
import { clearSessionStreamStore } from '../../lib/session-stream-store';
import { initDb } from '../../lib/db/migrations';
import { StreamGenerationStore } from '../../lib/db/stream-generations';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { readAppHistory, readGenerationMessages } from '../../lib/session-store/app-history';
import { finalizeGeneration } from '../../lib/session-store/generation';
import { mergeSessionHistory } from '../../lib/live-stream/reconcile-cache';
import { acknowledgePendingUserMessages, addPendingUserMessage, clearAllSessionCache } from '../../lib/session-cache';
import { registerNativeFixtureSessions } from './native-session-fixture';
import type { AgentStreamOptions, ChatSession } from '../../types';

const nodeRequire = createRequire(import.meta.url);

// Keep the production POST and attachment processing intact. Only unrelated
// services and the stream launch are replaced; the captured launch parameters
// then drive a real SDK Agent and the App's real SQLite persistence below.
async function loadPost(db: Database.Database, session: ChatSession, launched: (options: AgentStreamOptions) => void) {
  const overrides: Record<string, unknown> = {
    '@/lib/skill-resolver': skillResolver,
    '@/lib/agent-client': { streamChat: (options: AgentStreamOptions) => { launched(options); return new ReadableStream({ start(controller) { controller.close(); } }); } },
    '@/lib/db': { getDb: () => db, StreamGenerationStore, expireTerminalSdkTasks: () => {}, getSession: () => session,
      getSetting: () => undefined, updateSessionModel: () => {}, updateSessionProvider: () => {}, updateSessionProviderId: () => {},
      renewSessionLock: () => {}, releaseSessionLock: () => {}, setSessionRuntimeStatus: () => {} },
    '@/lib/provider-resolver': { resolveProvider: () => ({ model: 'test', provider: undefined }) },
    '@/lib/telegram-bot': { notifySessionStart: async () => {} },
    '@/lib/stream-registry': { getStreamRegistry: () => ({ register: (_sessionId: string,
      factory: (controller: AbortController, generation: string) => ReadableStream) => ({
        collectorStream: factory(new AbortController(), 'generation'), generation: {},
      }) }) },
    './_runtime-callbacks': { createRuntimeCallbacks: () => ({}) },
    './_request-validator': { validateChatRequestAsync: async (request: NextRequest) => ({
      sessionId: session.id, session, body: await request.json(), lockId: 'offline-lock',
    }), releaseResources: () => {} },
    './_file-attachments': attachments,
    './_stream-collector': { collectStreamResponse: (_stream: ReadableStream, _id: string, _options: unknown, complete: () => void) => complete() },
  };
  const { outputFiles } = await build({ entryPoints: ['src/app/api/chat/route.ts'], bundle: true, write: false,
    platform: 'node', format: 'cjs', external: ['next/server', ...Object.keys(overrides)], plugins: [{
      name: 'offline-cli-context', setup(builder) {
        builder.onResolve({ filter: /^@\/lib\/cli-tools-context$/ }, () => ({ path: 'context', namespace: 'offline' }));
        builder.onLoad({ filter: /.*/, namespace: 'offline' }, () => ({ contents:
          "export async function buildCliToolsContext() { return 'Existing system instructions'; }" }));
      },
    }] });
  const loaded = { exports: {} as { POST: (request: NextRequest) => Promise<Response> } };
  new Function('module', 'exports', 'require', outputFiles[0].text)(loaded, loaded.exports,
    (id: string) => id in overrides ? overrides[id] : nodeRequire(id));
  return loaded.exports.POST;
}

for (const { literalPrefix, skill } of [
  { literalPrefix: false, skill: false }, { literalPrefix: true, skill: false },
  { literalPrefix: false, skill: true }, { literalPrefix: true, skill: true },
]) {
  test(`steered input ${skill ? 'with a skill badge ' : ''}${literalPrefix ? 'containing the instruction literally' : 'with a hidden instruction'} remains one verbatim user message after completion`, async t => {
    const sessionId = `steer-${literalPrefix ? 'literal' : 'plain'}${skill ? '-skill' : ''}`;
    const text = literalPrefix ? `${STEER_MESSAGE_PROMPT}\n\n直接扩展员工账号表` : '直接扩展员工账号表';
    const skillName = skill ? 'superpowers:brainstorming' : undefined;
    const badgeAppend = skillName ? buildBadgeAppend({ id: `/${skillName}`, name: skillName, type: 'skill' }) : undefined;
    // useMessageInput encodes the selected skill separately from the actual
    // text; useChatSendMessage uses these same blocks for its optimistic echo.
    const blocksJson = JSON.stringify([...(skillName ? [{ type: 'skill', name: skillName }] : []), { type: 'text', text }]);
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'steer-history-'));
    const db = new Database(':memory:');
    t.after(() => { unregisterSendFn(sessionId); clearQueue(sessionId); clearSessionStreamStore(); clearAllSessionCache();
      db.close(); fs.rmSync(directory, { recursive: true, force: true }); });
    initDb(db); db.exec("UPDATE sdk_store_control SET cutover_state='active'");
    db.prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId); registerNativeFixtureSessions(db);
    const lifecycle = new StreamGenerationStore(db);
    lifecycle.registerStreamGeneration(sessionId, 'generation', Date.now());
    const session = { id: sessionId, title: 'Offline steer regression', working_directory: directory } as ChatSession;
    let options: AgentStreamOptions | undefined;
    const post = await loadPost(db, session, value => { options = value; });
    let resolveSent!: () => void;
    let rejectSent!: (error: unknown) => void;
    const sent = new Promise<void>((resolve, reject) => { resolveSent = resolve; rejectSent = reject; });
    const requests: Array<{ stream?: boolean; messages: Array<{ role: string; content: unknown }> }> = [];
    t.mock.method(globalThis, 'fetch', async (url: unknown, init?: RequestInit) => {
      if (String(url).endsWith('/stream-status')) return Response.json({ active: true, dbActive: false });
      assert.match(String(url), /^https:\/\/sdk-test\.invalid\//);
      const body = JSON.parse(String(init?.body)) as { stream?: boolean; messages: Array<{ role: string; content: unknown }> };
      requests.push(body);
      if (!body.stream) return Response.json({ choices: [{ message: { role: 'assistant', content: '已扩展员工账号表' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1 } });
      return new Response('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: '已扩展员工账号表' }, finish_reason: null }] })
        + '\n\ndata: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
    });
    registerSendFn(sessionId, async (content, files, userPromptAppend, displayOverride) => {
      try {
        const response = await post(new NextRequest('http://localhost/api/chat', { method: 'POST',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session_id: sessionId,
            content, files, userPromptAppend, displayOverride }) }));
        assert.equal(response.status, 200); resolveSent(); return true;
      } catch (error) { rejectSent(error); return false; }
    });
    const queuedId = enqueueMessage(sessionId, { content: text, blocksJson, skillName, skillSourceId: skillName ? 'fixture' : undefined, badgeAppend });
    assert.equal(steerMessage(sessionId, queuedId), true); tryDrainNow(sessionId); await sent;
    assert.ok(options);
    const streamOptions = options;
    const runtime = await createAppSessionRuntime(sessionId, 'generation', { db });
    const agent = createAgent({ cwd: directory, apiType: 'openai-completions', apiKey: 'test',
      baseURL: 'https://sdk-test.invalid/v1', model: 'test', settingSources: [], includePartialMessages: true,
      agent: { description: 'offline', prompt: '', appendPrompt: streamOptions.appendSystemPrompt,
        capabilities: { allowedTools: [] } }, ...runtime.agentOptions });
    runtime.attach(agent);
    try {
      const result = await runtime.run(() => agent.prompt(streamOptions.prompt));
      assert.notEqual(result.is_error, true, JSON.stringify(result));
      assert.equal(requests.length, 1);
      const firstSystem = JSON.stringify(requests[0].messages.filter(message => message.role === 'system'));
      assert.ok(firstSystem.includes(STEER_MESSAGE_PROMPT), 'model receives the steering instruction in system context');
      assert.ok(firstSystem.includes('Existing system instructions'));
      if (badgeAppend) assert.ok(firstSystem.includes(JSON.stringify(badgeAppend).slice(1, -1)), 'skill instructions remain available to the model');
      lifecycle.markGenerationTerminal(sessionId, 'generation', 2); await runtime.close();
      finalizeGeneration(db, { appSessionId: sessionId, generationId: 'generation' });
      const proof = lifecycle.readPersistedGeneration(sessionId, 'generation')!.proof;
      const history = await readAppHistory(db, sessionId); assert.ok(history);
      const generation = readGenerationMessages(db, sessionId, 'generation', proof.commitToken);
      assert.equal(generation.status, 200); const generationMessages = generation.body.messages; assert.ok(generationMessages);
      addPendingUserMessage({ id: 'temp-steer', session_id: sessionId, role: 'user', content: blocksJson,
        created_at: new Date().toISOString() });
      const merged = mergeSessionHistory(sessionId, [], generationMessages);
      const userTexts = (messages: typeof history.messages) => messages.filter(message => message.role === 'user').map(message => message.content);
      try {
        assert.deepEqual(userTexts(history.messages), [text], 'durable history must contain only the original input');
        assert.deepEqual(userTexts(generationMessages), [text], 'generation handoff must preserve the same input');
        assert.deepEqual(userTexts(merged.messages), [text], 'completion must replace the optimistic input, never duplicate it');
        assert.deepEqual(merged.acknowledgedPendingIds, ['temp-steer']);
        acknowledgePendingUserMessages(sessionId, merged.acknowledgedPendingIds);
        const repeated = mergeSessionHistory(sessionId, merged.messages, generationMessages);
        assert.deepEqual(userTexts(repeated.messages), [text], 'repeated handoff must stay idempotent');
      } catch (error) {
        t.diagnostic(JSON.stringify({ routePrompt: streamOptions.prompt, systemPrompt: streamOptions.appendSystemPrompt,
          historyUserTexts: userTexts(history.messages), generationUserTexts: userTexts(generationMessages),
          mergedUserTexts: userTexts(merged.messages), acknowledged: merged.acknowledgedPendingIds }));
        throw error;
      }
      const nextText = skill ? text : '继续检查';
      if (skill) {
        addPendingUserMessage({ id: 'temp-steer-repeat', session_id: sessionId, role: 'user', content: blocksJson,
          created_at: new Date().toISOString(), _optimisticBaselineUserIds: history.messages.filter(message => message.role === 'user').map(message => message.id) });
        const staleHandoff = mergeSessionHistory(sessionId, merged.messages, generationMessages);
        assert.deepEqual(staleHandoff.acknowledgedPendingIds, [], 'the previous generation cannot confirm a second identical skill input');
        assert.ok(staleHandoff.messages.some(message => message.id === 'temp-steer-repeat'));
      }
      const nextResponse = await post(new NextRequest('http://localhost/api/chat', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session_id: sessionId, content: nextText,
          ...(skill ? { displayOverride: blocksJson, userPromptAppend: badgeAppend } : {}) }) }));
      assert.equal(nextResponse.status, 200); assert.ok(options);
      const nextOptions = options;
      lifecycle.registerStreamGeneration(sessionId, 'followup', Date.now());
      const resumed = await createAppSessionRuntime(sessionId, 'followup', { db });
      assert.equal(resumed.agentOptions.resume, runtime.agentOptions.sessionId, 'the next Agent resumes the persisted session');
      const nextAgent = createAgent({ cwd: directory, apiType: 'openai-completions', apiKey: 'test',
        baseURL: 'https://sdk-test.invalid/v1', model: 'test', settingSources: [], includePartialMessages: true,
        agent: { description: 'offline', prompt: '', appendPrompt: nextOptions.appendSystemPrompt,
          capabilities: { allowedTools: [] } }, ...resumed.agentOptions });
      resumed.attach(nextAgent);
      try {
        const nextResult = await resumed.run(() => nextAgent.prompt(nextOptions.prompt));
        assert.notEqual(nextResult.is_error, true, JSON.stringify(nextResult));
        assert.equal(requests.length, 2);
        const nextSystem = JSON.stringify(requests[1].messages.filter(message => message.role === 'system'));
        assert.ok(nextSystem.includes('Existing system instructions'));
        assert.ok(!nextSystem.includes(STEER_MESSAGE_PROMPT), 'steering instructions do not leak into a later request');
        if (!literalPrefix) assert.ok(!JSON.stringify(requests[1].messages).includes(STEER_MESSAGE_PROMPT),
          'hidden steering instructions are not restored as user history');
        await resumed.close();
        const nextHistory = await readAppHistory(db, sessionId); assert.ok(nextHistory);
        assert.deepEqual(userTexts(nextHistory.messages), [text, nextText], 'resume preserves literal user input verbatim');
        if (skill) {
          const nextMerged = mergeSessionHistory(sessionId, merged.messages, nextHistory.messages);
          assert.deepEqual(userTexts(nextMerged.messages), [text, text], 'each identical send has exactly one durable echo');
          assert.deepEqual(nextMerged.acknowledgedPendingIds, ['temp-steer-repeat']);
        }
      } finally { await resumed.close(); }
    } finally { await runtime.close(); }
  });
}
