import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createSession, getDb, closeDb, StreamGenerationStore } from '../../lib/db';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { finalizeGeneration } from '../../lib/session-store/generation';
import { readAppHistory, readGenerationMessages } from '../../lib/session-store/app-history';
import { writeAnnotation } from '../../lib/session-store/annotations';
import { recordSessionError } from '../../lib/session-store/events';
import { useContextUsage, type ContextUsageData } from '../../hooks/useContextUsage';
import type { Message, TokenUsage } from '../../types';

const usage = (inputTokens: number): TokenUsage => ({ inputTokens, outputTokens: 100,
  totalInputTokens: inputTokens, cacheReadTokens: 0, cacheCreationTokens: 0 });

function readUsage(messages: Message[]): ContextUsageData {
  function Usage() {
    const result = useContextUsage(messages, 'test-model', undefined, 200_000);
    return createElement('script', { type: 'application/json' }, JSON.stringify(result));
  }
  const html = renderToStaticMarkup(createElement(Usage));
  return JSON.parse(html.slice(html.indexOf('>') + 1, html.lastIndexOf('</script>'))) as ContextUsageData;
}

test('only successful compact blocks invalidate earlier usage, including legacy and inline shapes', () => {
  const earlier: Message = { id: 'earlier', session_id: 'session', role: 'assistant', content: 'Answer',
    created_at: '2026-12-08T00:00:00Z', token_usage: usage(20_000) };
  for (const prefix of [[], [{ type: 'text', text: 'Working before compact' }]]) {
    for (const [block, invalidates] of [
      [{ type: 'compact', phase: 'end', summary: 'Legacy successful summary' }, true],
      [{ type: 'compact', phase: 'end', compacted: true, summary: 'Summary' }, true],
      [{ type: 'compact', phase: 'end', compacted: false }, false],
      [{ type: 'compact', phase: 'failed', error: 'Failed' }, false],
      [{ type: 'compact', phase: 'end', error: 'Failed' }, false],
      [{ type: 'compact', phase: 'progress' }, false],
    ] as const) {
      const message = { ...earlier, id: 'compact', token_usage: undefined, content: JSON.stringify([...prefix, block]) };
      assert.equal(readUsage([earlier, message]).hasData, !invalidates, message.content);
      assert.equal(readUsage([earlier, message]).used, invalidates ? 0 : 20_100);
    }
  }
  assert.equal(readUsage([earlier, { ...earlier, id: 'plain', content: '[invalid JSON', token_usage: undefined }]).used, 20_100);
});

for (const outcome of ['stopped', 'failed', 'replied'] as const) {
  test(`inline automatic compaction keeps only post-compaction usage (${outcome})`, async t => {
    t.after(closeDb);
    const db = getDb();
    db.exec("UPDATE sdk_store_control SET cutover_state='active'");
    const session = createSession(`Compaction usage ${outcome}`);
    const rid = (id: string) => `${outcome}-${id}`;
    const generationId = `compact-usage-${outcome}`;
    const lifecycle = new StreamGenerationStore(db);
    lifecycle.registerStreamGeneration(session.id, generationId, Date.now());
    const runtime = await createAppSessionRuntime(session.id, generationId);
    const sid = runtime.agentOptions.sessionId!;
    try {
      await runtime.run(async () => {
        await runtime.coordinator.execute(sid, { kind: 'checkpoint', expectedRevision: null, changeSet: {
          kind: 'checkpoint', branchId: 'b', newRecords: [
            { recordId: rid('old-u'), actor: { kind: 'main' }, message: { id: 'old-u', role: 'user', content: 'Earlier question', timestamp: '2026-12-08T00:00:00Z' } },
            { recordId: rid('old-a'), actor: { kind: 'main' }, message: { id: 'old-a', role: 'assistant', content: 'Earlier answer', timestamp: '2026-12-08T00:00:01Z' } },
            { recordId: rid('u'), actor: { kind: 'main' }, message: { id: 'u', role: 'user', content: 'Current question', timestamp: '2026-12-08T00:00:02Z' } },
            { recordId: rid('a'), actor: { kind: 'main' }, message: { id: 'a', role: 'assistant', content: 'Working before compact', timestamp: '2026-12-08T00:00:03Z' } },
          ],
        } });
        writeAnnotation(db, session.id, { sessionId: sid, branchId: 'b', recordId: rid('old-a'), messageId: 'old-a' }, { tokenUsage: usage(20_000) });
        const summary = { summaryRecordId: rid('s'), covers: { branchId: 'b', recordIds: ['old-u', 'old-a', 'u', 'a'].map(rid) } };
        await runtime.coordinator.execute(sid, { kind: 'compact', expectedRevision: 1, changeSet: {
          kind: 'compact', branchId: 'b', newRecords: [
            { recordId: rid('s'), kind: 'summary', actor: { kind: 'sdk' }, message: { id: 's', role: 'user', content: 'Summary', timestamp: '2026-12-08T00:00:04Z' } },
          ], summary, context: { segments: [{ kind: 'summary', ...summary }] },
        } });
        if (outcome === 'replied') await runtime.coordinator.execute(sid, { kind: 'checkpoint', expectedRevision: 2, changeSet: {
          kind: 'checkpoint', branchId: 'b', newRecords: [
            { recordId: rid('final'), actor: { kind: 'main' }, message: { id: 'final', role: 'assistant', content: 'Answer after compact', timestamp: '2026-12-08T00:00:05Z' } },
          ],
        } });
      });
    } finally { await runtime.close(); }
    lifecycle.markGenerationTerminal(session.id, generationId, 1);
    // An interrupted turn can retain the last provider usage from before the
    // successful compact; a completed continuation supplies a newer sample.
    finalizeGeneration(db, { appSessionId: session.id, generationId }, usage(outcome === 'replied' ? 8_000 : 180_000));
    if (outcome === 'failed') recordSessionError(db, session.id, generationId, 'Provider failed after compact');
    const proof = lifecycle.readPersistedGeneration(session.id, generationId)!.proof;
    const handoff = readGenerationMessages(db, session.id, generationId, proof.commitToken);
    assert.equal(handoff.status, 200);
    closeDb();
    const history = (await readAppHistory(getDb(), session.id))!.messages;
    for (const messages of [handoff.body.messages!, history]) {
      const work = messages.find(message => message.content.includes('"type":"compact"'))!;
      assert.ok(work.content.includes('Working before compact'), 'compaction stays inside the original work group');
      const value = readUsage(messages);
      assert.equal(value.used, outcome === 'replied' ? 8_100 : 0);
      assert.equal(value.hasData, outcome === 'replied');
      assert.equal(value.ratio, outcome === 'replied' ? 0.0405 : 0);
      assert.equal(work.token_usage?.inputTokens, outcome === 'replied' ? 8_000 : undefined);
    }
  });
}
