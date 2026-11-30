import { canRollbackMessage, completedOutputDuration } from '@/components/chat/assistant-output-status';
import test from 'node:test';
import assert from 'node:assert/strict';
import { formatOutputDuration, getAssistantTextForCopy, resolveOutputTime, splitCompletedAssistantBlocks } from '@/components/chat/assistant-output-status';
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

test('copies only the final text when work process blocks are enabled', () => {
  const blocks: StreamingBlock[] = [
    { id: 'draft', type: 'text', content: ' intermediate answer ' },
    { id: 'tool', type: 'tool_use', content: '{}', toolName: 'Read', toolId: 'read-1' },
    { id: 'final', type: 'text', content: ' final answer ' },
  ];

  assert.equal(getAssistantTextForCopy(blocks, true), 'final answer');
  assert.equal(getAssistantTextForCopy(blocks, false), 'intermediate answer\nfinal answer');
});

test('returns empty copy text when work process blocks contain no final text', () => {
  const blocks: StreamingBlock[] = [
    { id: 'tool', type: 'tool_use', content: '{}', toolName: 'Read', toolId: 'read-1' },
  ];

  assert.equal(getAssistantTextForCopy(blocks, true), '');
});


test('SDK identities enable rollback without legacy rowids and streaming disables it', () => {
  const message = {role: 'user' as const, sources: [{sessionId:'s',branchId:'b',messageId:'m',recordId:'r'}]};
  assert.equal(canRollbackMessage(message, false), true);
  assert.equal(canRollbackMessage(message, true), false);
  assert.equal(canRollbackMessage({role:'user'}, false), false);
  assert.equal(canRollbackMessage({...message,role:'assistant'}, false), false);
});
test('completed duration uses persisted elapsed time and leaves missing history unknown', () => {
  assert.equal(completedOutputDuration(42000), '42s');
  assert.equal(completedOutputDuration(0), '0s');
  assert.equal(completedOutputDuration(undefined), undefined);
});
