import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compactHandler, type StreamContext } from '@/lib/agent-client/stream-handlers';
import type { AgentRuntimeEvent } from '@/types';

function forward(message: Parameters<typeof compactHandler>[0]) {
  const events: AgentRuntimeEvent[] = [];
  const context: StreamContext = {
    enqueue: event => { events.push(event); },
    sessionId: 'auto-compact-test',
    agentRef: { current: null },
    agentOptions: {},
    providerId: 'test-provider',
    telegramOpts: {},
  };
  compactHandler(message, context);
  return JSON.parse(events[0].data);
}

test('automatic compaction exposes provider failure instead of success', () => {
  const error = "500: utf-8 codec can't encode character: surrogates not allowed";
  const event = forward({ type: 'compact', phase: 'end', summary: '', error });
  assert.equal(event.phase, 'failed');
  assert.equal(event.error, error);
});

test('automatic compaction with empty summary is not successful', () => {
  assert.equal(forward({ type: 'compact', phase: 'end', summary: '' }).compacted, false);
});

test('automatic compaction preserves successful summary and progress', () => {
  assert.deepEqual(forward({ type: 'compact', phase: 'end', summary: 'new summary' }), {
    phase: 'end', summary: 'new summary',
  });
  assert.deepEqual(forward({ type: 'compact', phase: 'progress', text: 'partial' }), {
    phase: 'progress', text: 'partial',
  });
});
