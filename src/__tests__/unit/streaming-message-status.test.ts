import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('active chat wires WebSocket reconnect state to the streaming placeholder', () => {
  const chatView = readFileSync('src/components/chat/ChatView.tsx', 'utf8');
  const messageList = readFileSync('src/components/chat/MessageList.tsx', 'utf8');
  const streamingMessage = readFileSync('src/components/chat/StreamingMessage.tsx', 'utf8');

  assert.match(chatView, /useRuntimeWebSocketConnection/);
  assert.match(chatView, /shouldShowWebSocketReconnecting/);
  assert.match(messageList, /isWebSocketReconnecting/);
  assert.match(streamingMessage, /streaming\.reconnecting/);
});

test('shows a model-response placeholder after completed tool calls', () => {
  const streamingMessage = readFileSync('src/components/chat/StreamingMessage.tsx', 'utf8');

  assert.match(streamingMessage, /isAwaitingModelResponse/);
  assert.match(streamingMessage, /streaming\.waitingForModel/);
  assert.match(streamingMessage, /result\.type === 'tool_result' && result\.toolId === block\.toolId/);
  assert.match(streamingMessage, /SpinnerGap/);
});

test('assistant fork actions use the projected normal-message boundary and preserve explicit null', () => {
  const messageList = readFileSync('src/components/chat/MessageList.tsx', 'utf8');
  const streamingMessage = readFileSync('src/components/chat/StreamingMessage.tsx', 'utf8');
  assert.match(messageList, /forkSource=\{message\.forkSource\}/);
  assert.match(streamingMessage, /forkSource === undefined \? sources\?\.at\(-1\) : forkSource/);
  assert.match(streamingMessage, /sessionId && resolvedForkSource &&/);
  assert.match(streamingMessage, /<ForkButton sessionId=\{sessionId\} source=\{resolvedForkSource\}/);
});


test('streaming messages rely on the upstream LobeUI animation contract', () => {
  const streamingMessage = readFileSync('src/components/chat/StreamingMessage.tsx', 'utf8');
  const messageResponse = readFileSync('src/components/ai-elements/message.tsx', 'utf8');
  const markdownContent = readFileSync('src/components/ui/markdown-content.tsx', 'utf8');

  assert.doesNotMatch(streamingMessage, /initialTextContentByBlock/);
  assert.doesNotMatch(streamingMessage, /streamAnimationInitialContent/);
  assert.doesNotMatch(streamingMessage, /ResumedStreamingText/);
  assert.doesNotMatch(messageResponse, /streamAnimationInitialContent/);
  assert.doesNotMatch(markdownContent, /streamAnimationInitialContent/);
  assert.match(markdownContent, /animated=\{animated\}/);
});
