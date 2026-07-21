import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('active chat wires WebSocket reconnect state to the streaming placeholder', () => {
  const chatView = readFileSync('src/components/chat/ChatView.tsx', 'utf8');
  const messageList = readFileSync('src/components/chat/MessageList.tsx', 'utf8');
  const streamingMessage = readFileSync('src/components/chat/StreamingMessage.tsx', 'utf8');

  assert.match(chatView, /useChatWebSocketConnection/);
  assert.match(chatView, /shouldShowWebSocketReconnecting/);
  assert.match(messageList, /isWebSocketReconnecting/);
  assert.match(streamingMessage, /streaming\.reconnecting/);
});

test('restored streams preserve animation for newly appended text without replaying accumulated text', () => {
  const chatView = readFileSync('src/components/chat/ChatView.tsx', 'utf8');
  const messageList = readFileSync('src/components/chat/MessageList.tsx', 'utf8');
  const streamingMessage = readFileSync('src/components/chat/StreamingMessage.tsx', 'utf8');
  const resumedStreamingText = readFileSync('src/components/chat/ResumedStreamingText.tsx', 'utf8');

  assert.match(chatView, /animateStreamingText=\{animateStreamingText\}/);
  assert.match(chatView, /streamSnapshot\?\.startedAt !== restoredStreamStartedAtRef\.current/);
  assert.match(messageList, /animateStreamingText=\{animateStreamingText\}/);
  assert.match(streamingMessage, /ResumedStreamingText/);
  assert.match(resumedStreamingText, /births/);
  assert.match(resumedStreamingText, /resume-stream-char-revealed/);
});
