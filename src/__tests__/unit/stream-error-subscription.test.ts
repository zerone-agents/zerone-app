import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { createElement, useEffect, useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { useStreamSubscription } from '../../hooks/useStreamSubscription';
import { I18nContext } from '../../components/layout/I18nProvider';
import { translate, type TranslationKey } from '../../i18n';
import { clearSessionStreamStore, setSessionSnapshot } from '../../lib/session-stream-store';
import { clearAllSessionCache } from '../../lib/session-cache';
import { disposeLiveRuntime } from '../../lib/live-stream/browser-runtime';
import { emptyStreamSnapshot } from '../../lib/live-stream/delta-reducer';
import type { Message, SessionStreamSnapshot } from '../../types';

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalSocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
const originalFetch = globalThis.fetch;
const noop = () => {};
const localeContext = {
  locale: 'zh' as const,
  setLocale: noop,
  t: (key: TranslationKey, params?: Record<string, string | number>) => translate('zh', key, params),
};
class OfflineSocket {
  static OPEN = 1;
  readyState = 0;
  onclose: (() => void) | null = null;
  send(): void {}
  close(): void { this.readyState = 3; this.onclose?.(); }
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { port: '3000' } } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), { visibilityState: 'visible' }) });
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: OfflineSocket });
});

afterEach(() => {
  disposeLiveRuntime();
  clearSessionStreamStore();
  clearAllSessionCache();
  globalThis.fetch = originalFetch;
  for (const [key, original] of [['window', originalWindow], ['document', originalDocument], ['WebSocket', originalSocket]] as const) {
    if (original) Object.defineProperty(globalThis, key, original);
    else Reflect.deleteProperty(globalThis, key);
  }
});

const rawError = JSON.stringify({
  errorCode: 'chat.error.persistenceFailed',
  actionHintCode: 'chat.error.persistenceFailedHint',
  category: 'SESSION_PERSISTENCE_ERROR',
  rawMessage: 'WriteNotAuthorizedError: fencing: lease expired or identity mismatch',
});

for (const scenario of [
  { name: 'structured error without a snapshot code', error: rawError, errorCode: null, expected: rawError },
  { name: 'legacy code-only error', error: null, errorCode: 'chat.error.responseInterrupted', expected: JSON.stringify({ errorCode: 'chat.error.responseInterrupted' }) },
]) {
  test(`subscription preserves ${scenario.name} in temporary and persisted error messages`, async () => {
    const sessionId = `stream-error-${scenario.name}`;
    const previous: Message = { id: 'previous-answer', session_id: sessionId, role: 'assistant', content: 'Previously saved answer.', created_at: '2026-12-09T00:00:00.000Z' };
    const terminal: SessionStreamSnapshot = {
      ...emptyStreamSnapshot(sessionId, 1234),
      phase: 'error',
      completedAt: 1235,
      error: scenario.error,
      errorCode: scenario.errorCode,
      finalMessageContent: 'MUST NOT BECOME AN ASSISTANT ERROR MESSAGE',
    };
    setSessionSnapshot(sessionId, 1, terminal, false);
    let resolvePost!: (response: Response) => void;
    const pendingPost = new Promise<Response>(resolve => { resolvePost = resolve; });
    const posts: Array<{ session_id: string; role: string; content: string; generation_id: number }> = [];
    globalThis.fetch = async (url, init) => {
      if (String(url) === '/api/chat/messages' && init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        return pendingPost;
      }
      assert.match(String(url), /\/messages\?limit=/);
      return Response.json({ messages: [previous] });
    };

    let visible: Message[] = [];
    function Harness() {
      const [messages, setMessages] = useState<Message[]>([previous]);
      const [, setStreamSnapshot] = useState<SessionStreamSnapshot | null>(terminal);
      useStreamSubscription({ sessionId, setMessages, setStreamSnapshot,
        setStreamingSessionId: noop, setPendingApprovalSessionId: noop });
      useEffect(() => { visible = messages; }, [messages]);
      return null;
    }
    let root!: ReactTestRenderer;
    await act(async () => { root = create(createElement(I18nContext.Provider, { value: localeContext }, createElement(Harness))); });
    try {
      assert.deepEqual(posts, [{ session_id: sessionId, role: 'error', content: scenario.expected, generation_id: 1234 }]);
      assert.deepEqual(visible.map(message => message.role), ['assistant', 'error']);
      assert.equal(visible[1].id, `stream-error-local:${sessionId}:1234`);
      assert.equal(visible[1].content, scenario.expected);
      assert.equal(visible[0].content, previous.content);
      assert.doesNotMatch(visible.map(message => message.content).join('\n'), /MUST NOT BECOME/);

      const saved: Message = { ...visible[1], id: 'persisted-error' };
      await act(async () => { resolvePost(Response.json({ message: saved })); });
      assert.deepEqual(visible, [previous, saved]);
      assert.equal(visible[1].content, scenario.expected, 'Persistence must not lock the current Chinese display language into history');
    } finally {
      resolvePost(Response.json({}));
      await act(async () => root.unmount());
    }
  });
}
