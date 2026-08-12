import test from 'node:test';
import assert from 'node:assert/strict';
import { formatOutputDuration, resolveOutputTime, splitCompletedAssistantBlocks } from '@/components/chat/assistant-output-status';
import type { StreamingBlock } from '@/types';

test('formats whole assistant output duration in seconds and minutes', () => {
  assert.equal(formatOutputDuration(41_999), '41s');
  assert.equal(formatOutputDuration(84_999), '1m 24s');
  assert.equal(formatOutputDuration(-1), '0s');
});

test('accepts stream timestamps and persisted message timestamps', () => {
  assert.equal(resolveOutputTime(1_234), 1_234);
  assert.equal(resolveOutputTime('2026-08-11T12:00:00.000Z'), Date.parse('2026-08-11T12:00:00.000Z'));
  assert.equal(resolveOutputTime(undefined), undefined);
});

test('keeps only the last text block outside completed work details', () => {
  const blocks: StreamingBlock[] = [
    { id: 'reasoning', type: 'reasoning', content: 'thinking' },
    { id: 'middle', type: 'text', content: 'intermediate' },
    { id: 'tool', type: 'tool_use', content: '{}', toolName: 'Read', toolId: 'read-1' },
    { id: 'final', type: 'text', content: 'final answer' },
  ];
  const split = splitCompletedAssistantBlocks(blocks);
  assert.deepEqual(split.details.map((block) => block.id), ['reasoning', 'middle', 'tool']);
  assert.equal(split.finalText?.id, 'final');
});
