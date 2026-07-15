import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('does not hide the last persisted assistant message while streaming', () => {
  const source = readFileSync('src/components/chat/MessageList.tsx', 'utf8');

  assert.doesNotMatch(source, /isLast && \(isStreaming \|\| hasStreamSnapshot\)/);
});
