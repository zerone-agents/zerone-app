import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatLiveWorkStatus,
  getWorkProcessIconKind,
  getWorkProcessSummaries,
  groupWorkProcessBlocks,
  hasWorkProcessToolCalls,
} from '@/components/chat/work-process';
import type { StreamingBlock } from '@/types';

const block = (id: string, type: StreamingBlock['type'], overrides: Partial<StreamingBlock> = {}): StreamingBlock => ({
  id,
  type,
  content: '',
  ...overrides,
});

test('groups consecutive reasoning and tool calls around intermediate text and compact blocks', () => {
  const entries = groupWorkProcessBlocks([
    block('r1', 'reasoning'),
    block('t1', 'tool_use', { toolId: 'tool-1' }),
    block('tr1', 'tool_result', { toolId: 'tool-1' }),
    block('text1', 'text'),
    block('r2', 'reasoning'),
    block('compact1', 'compact'),
    block('t2', 'tool_use', { toolId: 'tool-2' }),
    block('text2', 'text'),
  ]);

  assert.deepEqual(entries.map((entry) => entry.kind), [
    'process', 'block', 'process', 'block', 'process', 'block',
  ]);
  assert.deepEqual(entries[0].kind === 'process' ? entries[0].blocks.map((item) => item.id) : [], ['r1', 't1', 'tr1']);
});

for (const toolName of ['Task', 'MultiTask', 'multitask']) {
test(`renders ${toolName} outside work process groups like compaction`, () => {
  const entries = groupWorkProcessBlocks([
    block('r1', 'reasoning'),
    block('read', 'tool_use', { toolName: 'Read', toolId: 'read-1' }),
    block('read-result', 'tool_result', { toolId: 'read-1' }),
    block('task', 'tool_use', { toolName, toolId: 'task-1' }),
    block('task-result', 'tool_result', { toolId: 'task-1' }),
    block('r2', 'reasoning'),
    block('bash', 'tool_use', { toolName: 'Bash', toolId: 'bash-1' }),
  ]);

  assert.deepEqual(entries.map((entry) => entry.kind), ['process', 'block', 'process']);
  assert.equal(entries[1].kind === 'block' ? entries[1].block.id : undefined, 'task');
  assert.deepEqual(entries[0].kind === 'process' ? entries[0].blocks.map((item) => item.id) : [], [
    'r1', 'read', 'read-result',
  ]);
  assert.deepEqual(entries[2].kind === 'process' ? entries[2].blocks.map((item) => item.id) : [], [
    'r2', 'bash',
  ]);
});
}

test('adds one trailing ellipsis to every live work status', () => {
  assert.equal(formatLiveWorkStatus('思考中'), '思考中...');
  assert.equal(formatLiveWorkStatus('Bash'), 'Bash...');
  assert.equal(formatLiveWorkStatus('模型生成中...'), '模型生成中...');
  assert.equal(formatLiveWorkStatus('Thinking…'), 'Thinking...');
});

test('combines completed work summaries in edit, read, and command order', () => {
  assert.deepEqual(getWorkProcessSummaries([
    block('bash', 'tool_use', { toolName: 'Bash' }),
    block('glob', 'tool_use', { toolName: 'Glob' }),
    block('edit', 'tool_use', { toolName: 'Edit' }),
    block('grep', 'tool_use', { toolName: 'Grep' }),
  ]), ['editedFiles', 'readFiles', 'ranCommands']);
});

test('classifies both Edit and Write as edited files', () => {
  assert.deepEqual(getWorkProcessSummaries([
    block('write', 'tool_use', { toolName: 'Write' }),
  ]), ['editedFiles']);
  assert.deepEqual(getWorkProcessSummaries([
    block('edit', 'tool_use', { toolName: 'Edit' }),
  ]), ['editedFiles']);
});

test('selects the completed work icon by edit, command, read, then tool priority', () => {
  assert.equal(getWorkProcessIconKind([
    block('read', 'tool_use', { toolName: 'Read' }),
    block('bash', 'tool_use', { toolName: 'Bash' }),
    block('edit', 'tool_use', { toolName: 'Edit' }),
  ]), 'edit');
  assert.equal(getWorkProcessIconKind([
    block('read', 'tool_use', { toolName: 'Read' }),
    block('bash', 'tool_use', { toolName: 'Bash' }),
  ]), 'command');
  assert.equal(getWorkProcessIconKind([block('grep', 'tool_use', { toolName: 'Grep' })]), 'read');
  assert.equal(getWorkProcessIconKind([block('skill', 'tool_use', { toolName: 'Skill' })]), 'skill');
  assert.equal(getWorkProcessIconKind([block('web', 'tool_use', { toolName: 'WebFetch' })]), 'web');
  assert.equal(getWorkProcessIconKind([block('task', 'tool_use', { toolName: 'Task' })]), 'tool');
});

test('summarizes Skill and web tools with dedicated categories', () => {
  assert.deepEqual(getWorkProcessSummaries([
    block('skill', 'tool_use', { toolName: 'Skill' }),
    block('fetch', 'tool_use', { toolName: 'WebFetch' }),
    block('search', 'tool_use', { toolName: 'WebSearch' }),
  ]), ['loadedSkill', 'accessedWeb']);
});

test('uses called tools only when no specialized work category exists', () => {
  assert.deepEqual(getWorkProcessSummaries([
    block('task', 'tool_use', { toolName: 'Task' }),
    block('reasoning', 'reasoning'),
  ]), ['calledTools']);
});

test('distinguishes completed thinking-only segments from segments with tool calls', () => {
  assert.equal(hasWorkProcessToolCalls([block('reasoning', 'reasoning')]), false);
  assert.equal(hasWorkProcessToolCalls([
    block('reasoning', 'reasoning'),
    block('task', 'tool_use', { toolName: 'Task' }),
  ]), true);
});
