import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('gates all persisted assistant actions with one non-streaming persisted-message condition', () => {
  const source = readFileSync('src/components/chat/MessageList.tsx', 'utf8');
  const streamingMessage = readFileSync('src/components/chat/StreamingMessage.tsx', 'utf8');

  assert.match(source, /const canShowAssistantActions = !isStreaming && !!message\.id && !!sessionId && !!message\._rowid;/);
  assert.match(source, /showActions=\{canShowAssistantActions\}/);
  assert.match(streamingMessage, /!isStreaming && showActions/);
});
