import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { createAgent, type AgentOptions } from '@zerone-agent/agent-sdk';
import { initDb } from '../../lib/db/migrations';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { readAppHistory, readGenerationMessages } from '../../lib/session-store/app-history';
import { StreamGenerationStore } from '../../lib/db/stream-generations';
import { finalizeGeneration } from '../../lib/session-store/generation';
import { registerNativeFixtureSessions } from './native-session-fixture';
import type { Message } from '../../types';

test('automatic compact stays inside the same assistant work group after SQLite history recovery', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 3, 0, 0, 0) });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'compact-order-'));
  const databasePath = path.join(directory, 'history.db');
  let db = new Database(databasePath);
  t.after(() => { if (db.open) db.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  db.pragma('foreign_keys=ON'); initDb(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id) VALUES ('compact-order')");
  registerNativeFixtureSessions(db);
  const lifecycle = new StreamGenerationStore(db);
  lifecycle.registerStreamGeneration('compact-order', 'generation', Date.now());
  let streamedRequests = 0;
  let summaryRequests = 0;
  let toolCalls = 0;
  const executionOrder: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: unknown, init?: RequestInit) => {
    assert.match(String(url), /^https:\/\/sdk-test\.invalid\//);
    t.mock.timers.tick(1_000);
    const body = JSON.parse(String(init?.body)) as { stream?: boolean };
    if (!body.stream) {
      summaryRequests++;
      executionOrder.push('compact');
      return Response.json({ choices: [{ message: { role: 'assistant', content: 'Summary of completed tool work' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1 } });
    }
    streamedRequests++;
    if (streamedRequests === 2) {
      return Response.json({ error: { message: 'maximum context length exceeded', code: 'context_length_exceeded' } }, { status: 400 });
    }
    const frames = streamedRequests === 1 ? [
      { choices: [{ index: 0, delta: { content: 'Checking the project before answering.' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'probe-call', type: 'function',
        function: { name: 'probe', arguments: '{}' } }] }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    ] : [
      { choices: [{ index: 0, delta: { content: 'Final answer after automatic compact.' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ];
    return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  });
  const runtime = await createAppSessionRuntime('compact-order', 'generation', { db });
  const config: AgentOptions = {
    cwd: directory, apiType: 'openai-completions', apiKey: 'test', baseURL: 'https://sdk-test.invalid/v1',
    model: 'test', settingSources: [], includePartialMessages: true, permissionMode: 'bypassPermissions',
    customTools: [{ name: 'probe', description: 'Read-only offline probe', inputSchema: { type: 'object', properties: {} },
      isReadOnly: () => true, async call() { toolCalls++; t.mock.timers.tick(1_000);
        return { type: 'tool_result' as const, tool_use_id: '', content: 'Tool work completed before compact.' }; } }],
    agent: { description: 'test', prompt: '', capabilities: { allowedTools: [] } },
  };
  const agent = createAgent({ ...config, ...runtime.agentOptions }); runtime.attach(agent);
  try {
    await runtime.run(async () => {
      for await (const event of agent.query('Inspect the project and then answer.')) {
        if (event.type === 'tool_result') executionOrder.push('tool-result');
        if (event.type === 'assistant' && JSON.stringify(event.message.content).includes('Final answer after automatic compact.')) executionOrder.push('final-answer');
        if (event.type === 'result') assert.notEqual(event.is_error, true, JSON.stringify(event));
      }
    });
    lifecycle.markGenerationTerminal('compact-order', 'generation', 10);
    await runtime.close();
    finalizeGeneration(db, { appSessionId: 'compact-order', generationId: 'generation' });
    const proof = lifecycle.readPersistedGeneration('compact-order', 'generation')!.proof;
    assert.equal(toolCalls, 1);
    assert.equal(summaryRequests, 1);
    assert.deepEqual(executionOrder, ['tool-result', 'compact', 'final-answer']);
    const sid = runtime.agentOptions.sessionId!;
    const state = await runtime.store.loadSession(sid); assert.ok(state);
    const history = await runtime.store.loadHistory(sid, state.currentBranchId, { includeSuperseded: true });
    const labels = (content: string) => [
      content.includes('Tool work completed before compact.') ? 'tool-result' : '',
      content.includes('Final answer after automatic compact.') ? 'final-answer' : '',
      content.includes('"type":"compact"') ? 'compact' : '',
    ].filter(Boolean);
    const restored = await readAppHistory(db, 'compact-order'); assert.ok(restored);
    const generation = readGenerationMessages(db, 'compact-order', 'generation', proof.commitToken);
    assert.equal(generation.status, 200); assert.ok('messages' in generation.body);
    const generationMessages = generation.body.messages; assert.ok(generationMessages);
    const paged: Message[] = [];
    let cursor: string | undefined;
    do {
      const page = await readAppHistory(db, 'compact-order', { limit: 1, cursor }); assert.ok(page);
      paged.unshift(...page.messages); cursor = page.nextCursor;
    } while (cursor);
    db.close();
    db = new Database(databasePath); db.pragma('foreign_keys=ON');
    const reopened = await readAppHistory(db, 'compact-order'); assert.ok(reopened);
    const reopenedGeneration = readGenerationMessages(db, 'compact-order', 'generation', proof.commitToken);
    assert.equal(reopenedGeneration.status, 200); assert.ok('messages' in reopenedGeneration.body);
    const reopenedGenerationMessages = reopenedGeneration.body.messages; assert.ok(reopenedGenerationMessages);
    try {
      assert.equal(restored.messages.length, 2, 'one user message and one assistant work group');
      const assistant = restored.messages[1];
      assert.equal(assistant.role, 'assistant');
      const blocks = JSON.parse(assistant.content) as { type: string; content?: string; text?: string }[];
      const compactIndex = blocks.findIndex(block => block.type === 'compact');
      const answerIndex = blocks.findIndex(block => block.text === 'Final answer after automatic compact.');
      const toolIndex = blocks.findIndex(block => block.content === 'Tool work completed before compact.');
      assert.ok(compactIndex >= 0, 'completed compact is visible inside the assistant work group');
      assert.ok(answerIndex >= 0, 'final answer is retained');
      assert.ok(toolIndex >= 0, 'original tool result is retained');
      assert.ok(toolIndex < compactIndex && compactIndex < answerIndex,
        `Restored order must be tool → compact → answer, got tool=${toolIndex}, compact=${compactIndex}, answer=${answerIndex}`);
      assert.deepEqual(restored.messages.map(message => message.created_at), [
        '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:01.000Z',
      ], 'presentation timestamps follow message events, not the deferred checkpoint time');
      assert.equal(assistant.durationMs, 5_000);
      assert.equal(assistant.sources?.length, 4, 'the work group retains tool, compact and final identities');
      const summary = history.records.find(record => record.kind === 'summary' && record.message.role === 'user');
      assert.ok(summary);
      assert.deepEqual((await readAppHistory(db, 'compact-order', { limit: 1, around: summary.recordId }))?.messages,
        [assistant], 'summary identity navigation opens its containing work group');
      assert.deepEqual(generationMessages, restored.messages, 'generation reconciliation uses the same chronological groups');
      assert.deepEqual(paged, restored.messages, 'cursor pages preserve the complete history ordering');
      assert.deepEqual(reopened.messages, restored.messages, 'history survives closing and reopening SQLite');
      assert.deepEqual(reopenedGenerationMessages, restored.messages, 'generation references survive SQLite reopen');
    } catch (error) {
      t.diagnostic('SDK loadHistory: ' + JSON.stringify(history.records.map(record => ({
        kind: record.kind, role: record.message.role, content: JSON.stringify(record.message.content).slice(0, 100),
        labels: labels(JSON.stringify(record.message.content)), timestamp: record.message.timestamp, createdAt: record.createdAt,
      }))));
      const describe = (messages: Message[]) => messages.map(message => ({ role: message.role,
        labels: labels(message.content), created_at: message.created_at, durationMs: message.durationMs }));
      t.diagnostic('App readAppHistory: ' + JSON.stringify(describe(restored.messages)));
      t.diagnostic('App readGenerationMessages: ' + JSON.stringify(describe(generationMessages)));
      throw error;
    }
  } finally { await runtime.close(); }
});
