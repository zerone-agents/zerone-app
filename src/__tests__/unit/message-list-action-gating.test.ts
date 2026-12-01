import test from 'node:test';
import assert from 'node:assert/strict';
import { canShowAssistantActions } from '@/components/chat/assistant-output-status';
import type { Message } from '@/types';

const sdkMessage: Message = {
  id: 'assistant-display',
  session_id: 'app-session',
  role: 'assistant',
  content: 'Completed answer',
  created_at: '2026-12-01T00:00:00.000Z',
  sources: [
    { sessionId: 'sdk-session', branchId: 'branch', messageId: 'message', recordId: 'record' },
  ],
};

test('completed SDK history exposes actions without a legacy rowid', () => {
  assert.equal(canShowAssistantActions(sdkMessage, 'app-session'), true);
});

test('temporary messages and legacy rowids do not authorize SDK actions', () => {
  const legacyMessage: Message = { ...sdkMessage, sources: undefined, _rowid: 1 };
  assert.equal(canShowAssistantActions({ ...sdkMessage, sources: undefined }, 'app-session'), false);
  assert.equal(canShowAssistantActions({ ...sdkMessage, sources: [] }, 'app-session'), false);
  assert.equal(canShowAssistantActions(legacyMessage, 'app-session'), false);
});

test('assistant actions require both a display message and an app session', () => {
  assert.equal(canShowAssistantActions({ ...sdkMessage, id: '' }, 'app-session'), false);
  assert.equal(canShowAssistantActions(sdkMessage, undefined), false);
  assert.equal(canShowAssistantActions(sdkMessage, ''), false);
});

test('user and runtime error messages do not expose assistant actions', () => {
  assert.equal(canShowAssistantActions({ ...sdkMessage, role: 'user' }, 'app-session'), false);
  assert.equal(canShowAssistantActions({ ...sdkMessage, role: 'error' }, 'app-session'), false);
});
