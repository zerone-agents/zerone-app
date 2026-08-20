import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('streaming expandable blocks keep their collapse control stable inside the block', () => {
  const body = readFileSync('src/components/ai-elements/collapsible-stream-body.tsx', 'utf8');
  const reasoning = readFileSync('src/components/ai-elements/reasoning.tsx', 'utf8');
  const compact = readFileSync('src/components/chat/CompactBlock.tsx', 'utf8');
  const toolCall = readFileSync('src/components/chat/ToolCallBlock.tsx', 'utf8');
  const multiTask = readFileSync('src/components/chat/MultiTaskChildrenView.tsx', 'utf8');

  assert.match(body, /isStreaming \? "h-\[min\(60vh,36rem\)\]" : "max-h-\[min\(60vh,36rem\)\]"/);
  assert.match(body, /min-h-0 flex-1 overflow-y-auto overscroll-contain/);
  assert.match(body, /shrink-0/);
  assert.doesNotMatch(body, /\bfixed\b|\bsticky\b/);

  assert.match(reasoning, /<CollapsibleStreamBody[\s\S]*isStreaming=\{isStreaming\}/);
  assert.match(compact, /<CollapsibleStreamBody[\s\S]*isStreaming=\{isStreaming\}/);
  assert.match(toolCall, /<CollapsibleStreamBody[\s\S]*isStreaming=\{isRunning\}/);

  assert.match(reasoning, /<MarkdownContent variant="full" animated=\{false\}>/);
  assert.doesNotMatch(compact, /<MessageResponse[\s\S]*animated=\{isStreaming\}/);
  assert.doesNotMatch(toolCall, /<MessageResponse animated=\{block\.isStreaming\}>/);
  assert.doesNotMatch(multiTask, /<MessageResponse animated=\{block\.isStreaming\}>/);
  assert.match(multiTask, /status === 'running' && "h-\[min\(60vh,36rem\)\]"/);
});
