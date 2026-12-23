import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test, type TestContext } from 'node:test';
import { systemHandler, type StreamContext } from '../../lib/agent-client/stream-handlers';
import { streamChat } from '../../lib/agent-client';
import { createProvider, createSession, getDb, closeDb } from '../../lib/db';
import { stopMemoryService } from '../../lib/memory/service';
import { compactAppSession } from '../../lib/session-store/compact';
import { clearQueue, enqueueMessage, steerMessage } from '../../lib/message-queue';
import { registerSendFn, STEER_MESSAGE_PROMPT, tryDrainNow, unregisterSendFn } from '../../lib/queue-drainer';
import type { AgentStreamOptions } from '../../types';

before(() => {
  // setup.ts can inherit a caller's data directory. Never write fixtures there.
  assert.ok(process.env.ZERONE_DATA_DIR);
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid),
    'run with the unit test setup and no preconfigured ZERONE_DATA_DIR');
});

function readDates() {
  const file = path.join(process.env.ZERONE_DATA_DIR!, 'logs/server/diagnostic.log');
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : [];
  return lines.map(line => JSON.parse(line)).filter(entry => entry.event === 'session.prompt-date');
}

const context: StreamContext = {
  sessionId: 'date-check', agentOptions: {}, agentRef: { current: null },
  enqueue: () => {}, providerId: 'offline', telegramOpts: {},
};

test('SDK init logs the observed date separately from the host day, without prompt text', t => {
  const previous = process.env.AGENT_SDK_VERSION;
  process.env.AGENT_SDK_VERSION = '4.2.8';
  t.after(() => {
    if (previous === undefined) delete process.env.AGENT_SDK_VERSION;
    else process.env.AGENT_SDK_VERSION = previous;
  });
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 19, 0, 5).getTime() });
  const prompt = [
    'private instructions', '<environment>', 'Working directory: /private/project',
    "Today's date: Sat Dec 12 2026", '</environment>',
    '<memories>', "Today's date: Fri Dec 11 2026", '</memories>',
  ].join('\n');
  const before = readDates().length;
  systemHandler({ type: 'system', subtype: 'init', system_prompt: prompt }, context);
  const entries = readDates().slice(before);
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0].metadata, {
    sessionId: 'date-check', sdkVersion: '4.2.8',
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time',
    localDate: '2026-12-19', promptDate: '2026-12-12', status: 'mismatch',
  });
  assert.doesNotMatch(JSON.stringify(entries), /private|memories|Dec 11/);
});

test('SDK 4.2.9 dates are local calendar days, including the fixed-offset fallback', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 19, 0, 5).getTime() });
  const before = readDates().length;
  for (const zone of ['Asia/Shanghai, UTC+08:00', 'local time, UTC-03:30']) {
    const prompt = [
      '<environment>', `Today's date: 2026-12-12 (${zone})`, '</environment>',
      '<memories>', "Today's date: 2026-12-11 (UTC, UTC+00:00)", '</memories>',
    ].join('\n');
    systemHandler({ type: 'system', subtype: 'init', system_prompt: prompt }, context);
  }
  const entries = readDates().slice(before);
  assert.deepEqual(entries.map(({ metadata }) => [metadata.promptDate, metadata.status]), [
    ['2026-12-12', 'mismatch'], ['2026-12-12', 'mismatch'],
  ]);
  assert.doesNotMatch(JSON.stringify(entries), /UTC\+08:00|UTC-03:30|memories|2026-12-11/);
});

test('missing, invalid and ambiguous SDK dates stay unknown rather than using a guessed date', () => {
  const date = "Today's date: Sat Dec 12 2026";
  const block = `<environment>\n${date}\n</environment>`;
  const prompts = [
    undefined, date, block.replace('Dec 12', 'Feb 31'),
    block.replace(date, "Today's date: 2026-02-29 (UTC, UTC+00:00)"),
    block.replace(date, "Today's date: 2026-12-12 (UTC, UTC+00:00) private instructions"),
    block.replace(date, "Today's date: private instructions"),
    block.replace(date, `${date}\n${date}`), `${block}\n${block}`,
  ];
  const before = readDates().length;
  for (const system_prompt of prompts) {
    systemHandler({ type: 'system', subtype: 'init', system_prompt }, context);
  }
  systemHandler({ type: 'system', subtype: 'retry', system_prompt: block }, context);
  const entries = readDates().slice(before);
  assert.equal(entries.length, prompts.length);
  for (const { metadata } of entries) {
    assert.equal(metadata.promptDate, null);
    assert.equal(metadata.status, 'unknown');
  }
  assert.doesNotMatch(JSON.stringify(entries), /private instructions/);
});

function offlineChat(t: TestContext) {
  const cwd = process.env.ZERONE_DATA_DIR!;
  t.mock.method(os, 'homedir', () => cwd);
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 12, 23, 55).getTime() });
  t.after(async () => {
    await stopMemoryService();
    closeDb();
  });
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const { id: sessionId } = createSession('date regression');
  const provider = createProvider({
    name: 'offline', protocol: 'openai', api_key: 'test', base_url: 'https://sdk-test.invalid/v1',
  });
  const requests: Array<Array<{ role: string; content: string }>> = [];
  let reply = 'earlier answer';
  t.mock.method(globalThis, 'fetch', async (url: unknown, init?: RequestInit) => {
    if (String(url).endsWith('/stream-status')) return Response.json({ active: true, dbActive: false });
    assert.match(String(url), /^https:\/\/sdk-test\.invalid\//);
    requests.push(JSON.parse(String(init?.body)).messages);
    const frames = [
      { choices: [{ index: 0, delta: { content: reply }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ];
    return new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  });
  async function send(generationId: string, prompt: string,
    extra: Pick<AgentStreamOptions, 'appendSystemPrompt' | 'onSafeBoundary' | 'abortController'> = {}) {
    const start = requests.length;
    const reader = streamChat({
      sessionId, generationId, provider, prompt, model: 'test', workingDirectory: cwd,
      ...extra,
    }).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      assert.notEqual(value.type, 'error', value.data);
    }
    assert.equal(requests.length, start + 1);
    return requests[start];
  }
  return { send, sessionId, cwd, provider, setReply: (text: string) => { reply = text; } };
}

test('resuming SQLite history refreshes the date in the model request and its diagnostic', async t => {
  const { send } = offlineChat(t);
  const before = readDates().length;
  const first = await send('first', 'original question');
  assert.match(first[0].content, /^Today's date: 2026-12-12 \(/m);
  t.mock.timers.setTime(new Date(2026, 11, 19, 0, 5).getTime());
  const resumed = await send('resumed', 'continue');
  assert.equal(resumed[0].role, 'system');
  assert.match(resumed[0].content, /^Today's date: 2026-12-19 \(/m);
  assert.ok(resumed.some(message => message.role === 'user' && message.content === 'original question'));
  assert.deepEqual(readDates().slice(before).map(({ metadata }) =>
    [metadata.generationId, metadata.promptDate, metadata.status]), [
    ['first', '2026-12-12', 'match'],
    ['resumed', '2026-12-19', 'match'],
  ]);
});

test('a dated summary survives compaction without replacing the new query date', async t => {
  const { send, sessionId, cwd, provider, setReply } = offlineChat(t);
  await send('first', 'original question');
  await send('second', 'more details');
  const summary = "Earlier report: Today's date: Sat Dec 12 2026";
  setReply(summary);
  const compact = compactAppSession(sessionId, 'compact', {
    cwd, apiType: 'openai-completions', apiKey: provider.api_key ?? undefined, baseURL: provider.base_url ?? undefined,
    model: 'test', settingSources: [],
  }, { protectedQueries: 0, toolProtectedQueries: 0 });
  for (;;) {
    const step = await compact.next();
    if (step.done) {
      assert.equal(step.value.compacted, true);
      break;
    }
  }
  setReply('continued');
  t.mock.timers.setTime(new Date(2026, 11, 13, 0, 5).getTime());
  const messages = await send('after-compact', 'continue');
  assert.ok(messages.some(m => m.role === 'user' && m.content.includes(summary)));
  assert.match(messages[0].content, /^Today's date: 2026-12-13 \(/m);
  assert.doesNotMatch(messages[0].content, /Dec 12 2026|2026-12-12/);
  assert.equal(readDates().at(-1).metadata.promptDate, '2026-12-13');
});

test('Steer takes the date at dispatch, not when queued before midnight', { timeout: 10000 }, async t => {
  const { send, sessionId } = offlineChat(t);
  t.after(() => {
    unregisterSendFn(sessionId);
    clearQueue(sessionId);
  });
  const controller = new AbortController();
  const first = await send('working', 'first request', {
    abortController: controller,
    onSafeBoundary: boundary => {
      if (boundary !== 'assistant_complete') return false;
      const id = enqueueMessage(sessionId, { content: 'adjust the plan' });
      return steerMessage(sessionId, id);
    },
  });
  assert.equal(controller.signal.aborted, true);
  assert.match(first[0].content, /^Today's date: 2026-12-12 \(/m);
  t.mock.timers.setTime(new Date(2026, 11, 13, 0, 5).getTime());
  const steered = new Promise<Awaited<ReturnType<typeof send>>>(resolve => {
    registerSendFn(sessionId, (content, _files, appendSystemPrompt) => {
      resolve(send('steered', content, { appendSystemPrompt }));
      return true;
    });
    tryDrainNow(sessionId);
  });
  const messages = await steered;
  assert.ok(messages[0].content.includes(STEER_MESSAGE_PROMPT));
  assert.match(messages[0].content, /^Today's date: 2026-12-13 \(/m);
  assert.equal(messages.at(-1)?.content, 'adjust the plan');
  assert.equal(readDates().at(-1).metadata.promptDate, '2026-12-13');
});
