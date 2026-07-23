import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('renders the optimistic user message before starting the stream', () => {
  const source = readFileSync('src/hooks/useChatSendMessage.ts', 'utf8');
  const optimisticUpdate = source.indexOf('setMessages((prev) => [...prev, userMessage]);');
  const startStreamCall = source.indexOf('const started = await startStream({');

  assert.ok(optimisticUpdate >= 0, 'must append the user message optimistically');
  assert.ok(startStreamCall >= 0, 'must start the response stream');
  assert.ok(
    optimisticUpdate < startStreamCall,
    'the user message must render before stream status can show a model-response placeholder'
  );
});
