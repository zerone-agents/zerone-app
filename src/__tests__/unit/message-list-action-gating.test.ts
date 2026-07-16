import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('keeps persisted assistant actions visible while only the live streaming message hides them', () => {
  const source = readFileSync('src/components/chat/MessageList.tsx', 'utf8');
  const streamingMessage = readFileSync('src/components/chat/StreamingMessage.tsx', 'utf8');

  assert.match(source, /const canShowAssistantActions = !!message\.id && !!sessionId && !!message\._rowid;/);
  assert.doesNotMatch(source, /const canShowAssistantActions = !isStreaming/);
  assert.match(source, /showActions=\{canShowAssistantActions\}/);
  assert.match(streamingMessage, /!isStreaming && showActions/);
});
