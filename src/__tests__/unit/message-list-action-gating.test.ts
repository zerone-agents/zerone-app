import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('hides the last persisted assistant actions when a new response starts streaming', () => {
  const source = readFileSync('src/components/chat/MessageList.tsx', 'utf8');
  const streamingMessage = readFileSync('src/components/chat/StreamingMessage.tsx', 'utf8');

  assert.match(source, /const canShowAssistantActions = !!message\.id && !!sessionId && !!message\._rowid;/);
  assert.match(source, /const isLastAssistant = !isStreaming && index === lastAssistantIndex/);
  assert.match(source, /showActions=\{canShowAssistantActions\}/);
  assert.match(streamingMessage, /!isStreaming && showActions/);
});
