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
