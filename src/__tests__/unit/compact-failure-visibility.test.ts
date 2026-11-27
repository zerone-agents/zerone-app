import { registerNativeFixtureSessions } from './native-session-fixture';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { SDKCompactMessage } from '@zerone-agent/agent-sdk';
import type { AppCompactResult as CompactSessionResult } from '@/lib/session-store/compact';
import { createCompactRuntimeStream } from '@/app/api/chat/compact/_compact-event-stream';
import { collectCompactStream } from '@/app/api/chat/compact/_collect-compact-stream';
import { getStreamRegistry } from '@/lib/stream-registry';
import {
  acquireSessionLock,
  getDb,
  getMessages,
  getSession,
  setSessionRuntimeStatus,
  StreamGenerationStore,
} from '@/lib/db';
import {
  updateOrCreateCompactBlock,
  type StreamCore,
} from '@/lib/stream-session-manager/stream-blocks';
import {
  parseContentBlocks,
  parsedToStreamingBlocks,
} from '@/components/chat/message-parsers';
import type { AgentRuntimeEvent } from '@/types';
import { createAppSessionRuntime } from '@/lib/session-store/runtime';
import { readAppHistory } from '@/lib/session-store/app-history';
import { appendAppMessage } from '@/lib/session-store/app-operations';
import { compactAppSession } from '@/lib/session-store/compact';
import os from 'node:os';

/** Issue #195: a failed manual /compact must surface a visible error state and
 * must never render the success label. SDK 3.5.0 carries the failure reason on
 * the terminal compact event and the session result (`error?: string`). */

const RATE_LIMIT_ERROR = 'OpenAI API error: 429 Too Many Requests: rate limit exceeded, retry after 12s';

function baseResult(over: Partial<CompactSessionResult>): CompactSessionResult {
  return {
    summary: '',
    compacted: false,
    ...over,
  };
}

async function* fakeCompactStream(
  msgs: SDKCompactMessage[],
  result: CompactSessionResult,
): AsyncGenerator<SDKCompactMessage, CompactSessionResult> {
  for (const msg of msgs) yield msg;
  return result;
}

async function drainEvents(stream: ReadableStream<AgentRuntimeEvent>): Promise<AgentRuntimeEvent[]> {
  const reader = stream.getReader();
  const events: AgentRuntimeEvent[] = [];
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    events.push(next.value);
  }
  return events;
}

function compactPhases(events: AgentRuntimeEvent[]): string[] {
  return events
    .filter((e) => e.type === 'compact')
    .map((e) => (JSON.parse(e.data) as { phase: string }).phase);
}

function compactPayloads(events: AgentRuntimeEvent[]): Array<Record<string, unknown>> {
  return events
    .filter((e) => e.type === 'compact')
    .map((e) => JSON.parse(e.data) as Record<string, unknown>);
}

function makeStreamCore(): StreamCore {
  return {
    sessionId: 'compact-failure-test',
    streamingBlocksArray: [],
    toolUsesArray: [],
    toolResultsArray: [],
    accumulatedText: '',
    accumulatedReasoning: '',
    toolOutputAccumulated: '',
    toolTimeoutInfo: null,
    isIdleTimeout: false,
  };
}

it('translates a failed SDK compaction into a failed phase and never emits a success end', async () => {
  const gen = fakeCompactStream([
    { type: 'compact', phase: 'start' },
    { type: 'compact', phase: 'progress', text: 'partial summary ' },
    { type: 'compact', phase: 'end', summary: '', error: RATE_LIMIT_ERROR },
  ], baseResult({ error: RATE_LIMIT_ERROR }));

  const events = await drainEvents(createCompactRuntimeStream(gen));

  assert.deepEqual(compactPhases(events), ['start', 'progress', 'failed']);
  const failed = compactPayloads(events).at(-1)!;
  assert.equal(failed.error, RATE_LIMIT_ERROR);
  assert.equal(failed.summary, undefined);
  assert.ok(events.some((e) => e.type === 'done'), 'stream must still terminate normally');
});

it('forwards a successful compaction end unchanged', async () => {
  const gen = fakeCompactStream([
    { type: 'compact', phase: 'start' },
    { type: 'compact', phase: 'progress', text: 'summ ' },
    { type: 'compact', phase: 'end', summary: 'the summary' },
  ], baseResult({ summary: 'the summary', compacted: true }));

  const events = await drainEvents(createCompactRuntimeStream(gen));

  assert.deepEqual(compactPhases(events), ['start', 'progress', 'end']);
  const end = compactPayloads(events).at(-1)!;
  assert.equal(end.summary, 'the summary');
  assert.equal(end.error, undefined);
  assert.ok(events.some((e) => e.type === 'done'));
});

it('renders nothing-to-compact as a neutral terminal, never a success', async () => {
  const gen = fakeCompactStream([
    { type: 'compact', phase: 'start' },
    { type: 'compact', phase: 'end', summary: '' },
  ], baseResult({}));

  const events = await drainEvents(createCompactRuntimeStream(gen));

  assert.deepEqual(compactPhases(events), ['start', 'end']);
  const end = compactPayloads(events).at(-1)!;
  assert.equal(end.compacted, false, 'nothing-to-compact must be explicitly marked compacted: false');
  assert.equal(end.summary, '');
  assert.equal(end.error, undefined);
});

it('gates the terminal on the authoritative result, not the end event', async () => {
  const gen = fakeCompactStream([
    { type: 'compact', phase: 'start' },
    { type: 'compact', phase: 'progress', text: 'looks done ' },
    { type: 'compact', phase: 'end', summary: 'premature summary' },
  ], baseResult({ error: RATE_LIMIT_ERROR }));

  const events = await drainEvents(createCompactRuntimeStream(gen));

  assert.deepEqual(compactPhases(events), ['start', 'progress', 'failed']);
  assert.equal(compactPayloads(events).at(-1)!.error, RATE_LIMIT_ERROR);
});

it('marks the compact block failed when the generator throws', async () => {
  async function* gen(): AsyncGenerator<SDKCompactMessage, CompactSessionResult> {
    yield { type: 'compact', phase: 'start' };
    throw new Error('Session not found: abc');
  }

  const events = await drainEvents(createCompactRuntimeStream(gen()));

  assert.deepEqual(compactPhases(events), ['start', 'failed']);
  const failed = compactPayloads(events).at(-1)!;
  assert.match(String(failed.error), /Session not found: abc/);
  assert.ok(events.some((e) => e.type === 'error'), 'hard errors keep the error event');
});

it('falls back to the failed result when the SDK ends without a terminal event', async () => {
  const gen = fakeCompactStream(
    [{ type: 'compact', phase: 'start' }],
    baseResult({ error: 'boom' }),
  );

  const events = await drainEvents(createCompactRuntimeStream(gen));

  assert.deepEqual(compactPhases(events), ['start', 'failed']);
  assert.equal(compactPayloads(events).at(-1)!.error, 'boom');
  assert.ok(events.some((e) => e.type === 'done'));
});

it('falls back to a success end when the SDK result is compacted without a terminal event', async () => {
  const gen = fakeCompactStream(
    [{ type: 'compact', phase: 'start' }],
    baseResult({ summary: 'late summary', compacted: true }),
  );

  const events = await drainEvents(createCompactRuntimeStream(gen));

  assert.deepEqual(compactPhases(events), ['start', 'end']);
  assert.equal(compactPayloads(events).at(-1)!.summary, 'late summary');
});

it('persists a failed compact block with its error and returns the session to idle', async () => {
  const db = getDb();
  const sessionId = crypto.randomUUID();
  const registry = getStreamRegistry();
  db.prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
  registerNativeFixtureSessions(db);
  const store = new StreamGenerationStore(db);
  assert.equal(acquireSessionLock(sessionId, 'compact-fail', 'test', 600), true);
  setSessionRuntimeStatus(sessionId, 'compacting');

  const gen = fakeCompactStream([
    { type: 'compact', phase: 'start' },
    { type: 'compact', phase: 'end', summary: '', error: RATE_LIMIT_ERROR },
  ], baseResult({ error: RATE_LIMIT_ERROR }));
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  async function* withRuntime(generationId:string):AsyncGenerator<SDKCompactMessage,CompactSessionResult>{
    const runtime=await createAppSessionRuntime(sessionId,generationId);
    try {return yield* gen;} finally {await runtime.close();}
  }
  const { collectorStream, generation } = registry.register(
    sessionId,
    (_abort,generationId) => createCompactRuntimeStream(withRuntime(generationId)),
    { sdkSessionId: '', lifecycle: store },
  );

  await collectCompactStream(collectorStream, sessionId, 'compact-fail', generation);

  const history=await readAppHistory(db,sessionId);
  assert.ok(history);
  const { messages } = history;
  const assistant = messages.find((m) => m.role === 'assistant');
  assert.ok(assistant, 'a failed compact attempt is still persisted for history');
  const blocks = JSON.parse(assistant.content) as Array<Record<string, unknown>>;
  assert.equal(blocks[0]?.type, 'compact');
  assert.equal(blocks[0]?.phase, 'failed');
  assert.equal(blocks[0]?.error, RATE_LIMIT_ERROR);
  assert.ok(
    !messages.some((m) => m.role === 'error'),
    'a graceful provider failure must not be recorded as a stream error message',
  );
  assert.equal(getSession(sessionId)?.runtime_status, 'idle');
  assert.deepEqual(getMessages(sessionId).messages,[]);
  registry.dispose();
});

it('persists a successful compact block with its summary through the same pipeline', async t => {
  const db = getDb();
  const sessionId = crypto.randomUUID();
  const registry = getStreamRegistry();
  db.prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
  registerNativeFixtureSessions(db);
  const store = new StreamGenerationStore(db);
  assert.equal(acquireSessionLock(sessionId, 'compact-ok', 'test', 600), true);
  setSessionRuntimeStatus(sessionId, 'compacting');

  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  for(let i=0;i<4;i++){
    await appendAppMessage(sessionId,'user',`question ${i}`);
    await appendAppMessage(sessionId,'assistant',`answer ${i}`);
  }
  t.mock.method(globalThis,'fetch',async()=>new Response('data: '+JSON.stringify({choices:[{index:0,delta:{content:'success summary'},finish_reason:null}]})+'\n\ndata: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}}));
  const { collectorStream, generation } = registry.register(
    sessionId,
    (_abort,generationId) => createCompactRuntimeStream(compactAppSession(sessionId,generationId,{
      cwd:os.homedir(),apiType:'openai-completions',apiKey:'test',baseURL:'https://test.invalid/v1',model:'test',settingSources:[],
    },{protectedQueries:0,toolProtectedQueries:0})),
    { sdkSessionId: '', lifecycle: store },
  );

  await collectCompactStream(collectorStream, sessionId, 'compact-ok', generation);

  const history=await readAppHistory(db,sessionId);
  assert.ok(history);
  const { messages } = history;
  const compactCards=messages.filter(m=>m.content.includes('"type":"compact"'));
  assert.equal(compactCards.length,1,'SDK acknowledgement is not a second summary');
  const assistant = compactCards[0];
  assert.ok(assistant);
  const blocks = JSON.parse(assistant.content) as Array<Record<string, unknown>>;
  assert.equal(blocks[0]?.type, 'compact');
  assert.equal(blocks[0]?.phase, 'end');
  assert.match(String(blocks[0]?.summary), /success summary/);
  assert.equal(blocks[0]?.error, undefined);
  assert.equal(getSession(sessionId)?.runtime_status, 'idle');
  assert.deepEqual(getMessages(sessionId).messages,[]);
  registry.dispose();
});

it('finalizes a streaming compact block into the failed state', () => {
  const stream = makeStreamCore();
  updateOrCreateCompactBlock(stream, { phase: 'start' });
  updateOrCreateCompactBlock(stream, { phase: 'progress', text: 'partial ' });
  updateOrCreateCompactBlock(stream, { phase: 'failed', error: 'rate limited' });

  const block = stream.streamingBlocksArray[0];
  assert.equal(block.type, 'compact');
  assert.equal(block.isStreaming, false);
  assert.equal(block.compactPhase, 'failed');
  assert.equal(block.compactError, 'rate limited');
  assert.equal(block.compactSummary, undefined);
  assert.equal(block.content, 'partial ');
});

it('creates a failed compact block when no streaming block exists', () => {
  const stream = makeStreamCore();
  updateOrCreateCompactBlock(stream, { phase: 'failed', error: 'boom' });

  const block = stream.streamingBlocksArray.at(-1)!;
  assert.equal(block.type, 'compact');
  assert.equal(block.compactPhase, 'failed');
  assert.equal(block.compactError, 'boom');
  assert.equal(block.isStreaming, false);
});

it('stores the neutral compacted marker on a nothing-to-compact end block', () => {
  const stream = makeStreamCore();
  updateOrCreateCompactBlock(stream, { phase: 'start' });
  updateOrCreateCompactBlock(stream, { phase: 'end', summary: '', compacted: false });

  const block = stream.streamingBlocksArray[0];
  assert.equal(block.compactPhase, 'end');
  assert.equal(block.compacted, false);
});

it('keeps success end blocks without a compacted marker', () => {
  const stream = makeStreamCore();
  updateOrCreateCompactBlock(stream, { phase: 'start' });
  updateOrCreateCompactBlock(stream, { phase: 'end', summary: 'ok' });

  assert.equal(stream.streamingBlocksArray[0].compacted, undefined);
});

it('replays a persisted failed compact block with its error', () => {
  const content = JSON.stringify([
    { type: 'compact', phase: 'failed', summary: '', content: '', error: 'rate limited' },
  ]);

  const parsed = parseContentBlocks(content);
  assert.equal(parsed[0]?.type, 'compact');
  assert.equal((parsed[0] as { error?: string }).error, 'rate limited');

  const blocks = parsedToStreamingBlocks(content);
  assert.equal(blocks[0]?.type, 'compact');
  assert.equal(blocks[0]?.compactPhase, 'failed');
  assert.equal(blocks[0]?.compactError, 'rate limited');
  assert.equal(blocks[0]?.isStreaming, false);
});

it('replays a persisted nothing-to-compact block as neutral', () => {
  const content = JSON.stringify([
    { type: 'compact', phase: 'end', summary: '', content: '', compacted: false },
  ]);

  const blocks = parsedToStreamingBlocks(content);
  assert.equal(blocks[0]?.compactPhase, 'end');
  assert.equal(blocks[0]?.compacted, false);
});
