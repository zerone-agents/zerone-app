import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StreamRegistry } from '../../lib/stream-registry';
import { StreamSyncServer } from '../../lib/live-stream/sync-server';
import { StreamDocument } from '../../lib/live-stream/delta-reducer';
import { SnapshotAssembly } from '../../lib/live-stream/snapshot-codec';
import { FOUR_SESSION_IDS, fourSessionEvents } from '../fixtures/four-session-stream';
import type { AgentRuntimeEvent } from '../../types';

for (const mode of ['live', 'replay'] as const) test(`four real streams converge exactly through bounded ${mode} and oversized snapshot recovery`, async t => {
  const registry = new StreamRegistry();
  const controllers = new Map<string, ReadableStreamDefaultController<AgentRuntimeEvent>>();
  const streams = FOUR_SESSION_IDS.map(sessionId => registry.register(sessionId, () => new ReadableStream({
    start(controller) { controllers.set(sessionId, controller); },
  }), { sdkSessionId: '' }));
  const drains = streams.map(async stream => {
    const reader = stream.collectorStream.getReader();
    while (!(await reader.read()).done) { /* collector receives unchanged events */ }
  });
  const documents = new Map(FOUR_SESSION_IDS.map((sessionId, index) => [sessionId,
    new StreamDocument({ sessionId, generationId: streams[index].generation.generationId }, registry.getSnapshot(sessionId)!.startedAt)]));
  const assemblies = new Map(FOUR_SESSION_IDS.map((sessionId, index) => [sessionId,
    new SnapshotAssembly({ sessionId, generationId: streams[index].generation.generationId, subscriptionEpoch: 'fixture' })]));
  const failures: unknown[] = [];
  const expectedContent = new Map(FOUR_SESSION_IDS.map(id => [id, { text: '', reasoning: '' }]));
  let maxFrameBytes = 0;
  const server = new StreamSyncServer(registry, { readyState: 1, bufferedAmount: 0, send(serialized, callback) {
    maxFrameBytes = Math.max(maxFrameBytes, Buffer.byteLength(serialized));
    const frame = JSON.parse(serialized);
    try {
      if (frame.type === 'stream.delta-batch') documents.get(frame.sessionId)!.applyBatch(frame, 'fixture');
      else if (frame.type === 'stream.snapshot-chunk') {
        const snapshot = assemblies.get(frame.sessionId)!.accept(frame);
        if (snapshot) documents.get(frame.sessionId)!.replaceSnapshot(snapshot, frame.throughSeq);
      } else failures.push(frame);
    } catch (error) { failures.push(error); }
    callback();
  } }, () => failures.push('transport failure'));
  t.after(() => { server.dispose(); registry.dispose(); });
  const subscribe = () => {
    for (const [index, sessionId] of FOUR_SESSION_IDS.entries()) server.handle({ type: 'stream.data-subscribe', protocolVersion: 2,
      sessionId, generationId: streams[index].generation.generationId, subscriptionEpoch: 'fixture', sinceSeq: 0,
      mode: index === 0 ? 'foreground' : 'background' });
  };
  if (mode === 'live') subscribe();
  // The oversized background event also exercises recovery after bounded retention expires.
  for (const { sessionId, event } of fourSessionEvents()) {
    if (event.type === 'text' || event.type === 'reasoning') expectedContent.get(sessionId)![event.type] += event.data;
    controllers.get(sessionId)!.enqueue(event);
  }
  for (const controller of controllers.values()) controller.close();
  await Promise.all([...drains, ...streams.map(stream => stream.generation.terminalObserved)]);
  if (mode === 'replay') subscribe();
  const deadline = Date.now() + 2000;
  while (FOUR_SESSION_IDS.some(sessionId => documents.get(sessionId)!.appliedSeq !== registry.getSequence(sessionId)) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.deepEqual(failures, []);
  assert.ok(maxFrameBytes <= 64 * 1024);
  for (const sessionId of FOUR_SESSION_IDS) {
    const view = documents.get(sessionId)!.view();
    // JSON transport omits optional undefined properties; all persisted/wire values must match.
    assert.deepEqual(JSON.parse(JSON.stringify(view)), JSON.parse(JSON.stringify(registry.getSnapshot(sessionId))));
    const ids = view.streamingBlocks.map(block => block.id);
    assert.equal(new Set(ids).size, ids.length, 'replay must never create duplicate React block keys');
    for (const kind of ['text', 'reasoning'] as const) {
      assert.equal(view.streamingBlocks.filter(block => block.type === kind).map(block => block.content).join(''), expectedContent.get(sessionId)![kind]);
    }
  }
});
