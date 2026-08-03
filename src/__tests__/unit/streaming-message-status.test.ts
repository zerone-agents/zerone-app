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


test('restored streams pass their initial text to LobeUI as the animation baseline', () => {
  const streamingMessage = readFileSync('src/components/chat/StreamingMessage.tsx', 'utf8');
  const messageResponse = readFileSync('src/components/ai-elements/message.tsx', 'utf8');
  const markdownContent = readFileSync('src/components/ui/markdown-content.tsx', 'utf8');

  assert.match(streamingMessage, /initialTextContentByBlock/);
  assert.match(streamingMessage, /streamAnimationInitialContent=\{initialTextContent\}/);
  assert.doesNotMatch(streamingMessage, /ResumedStreamingText/);
  assert.match(messageResponse, /streamAnimationInitialContent/);
  assert.match(markdownContent, /streamAnimationInitialContent/);
});
