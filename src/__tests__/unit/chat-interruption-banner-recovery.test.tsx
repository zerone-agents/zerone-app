import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { NextRequest } from 'next/server';
import { ChatInterruptionBanner } from '../../components/chat/ChatInterruptionBanner';
import { I18nContext } from '../../components/layout/I18nProvider';
import { readChatInterruptionState } from '../../lib/chat-interruption';
import { translate, type TranslationKey } from '../../i18n';
import { getPendingCollect } from '../../lib/pending-collects';
import { attachUnstartedChild, makeInterruptionParent, markInterrupted } from './chat-interruption-test-helper';

const originalActEnvironment = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
const originalFetch = globalThis.fetch;
const roots: ReactTestRenderer[] = [];

function sseOk(text: string): Response {
  const chunk = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
    choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] };
  const end = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(end)}\n\ndata: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
});

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount(); });
  globalThis.fetch = originalFetch;
  if (originalActEnvironment) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', originalActEnvironment);
  else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
});

function renderBanner(sessionId: string, interruption: NonNullable<ReturnType<typeof readChatInterruptionState>>, onContinued: () => void) {
  let root!: ReactTestRenderer;
  act(() => {
    root = create(createElement(I18nContext.Provider, {
      value: { locale: 'zh', setLocale: () => {}, t: (key: TranslationKey) => translate('zh', key) },
    }, createElement(ChatInterruptionBanner, {
      sessionId,
      interruption,
      onContinued,
      onRefresh: () => {},
    })));
  });
  roots.push(root);
  return root;
}

function buttonOf(root: ReactTestRenderer) {
  return root.root.findByProps({ 'data-testid': 'chat-interruption-continue' });
}

function textOf(root: ReactTestRenderer): string {
  return JSON.stringify(root.toJSON());
}

async function waitFor(predicate: () => boolean, ms = 8000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
}

test('banner click + double-click on redirected target starts model exactly once via real route', async () => {
  const parent = await makeInterruptionParent();
  markInterrupted(parent.db, parent.id, parent.generationId);
  attachUnstartedChild(parent.db, parent.id, parent.generationId, { status: 'rejected' });
  const interruption = readChatInterruptionState(parent.db, parent.id);
  assert.ok(interruption);
  assert.equal(interruption.generationId, parent.generationId);

  const { POST } = await import('../../app/api/chat/continue/route');
  let continueHttpCalls = 0;
  let modelCalls = 0;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : (input as Request)?.url ?? String(input);
    if (url.includes('/api/chat/continue')) {
      continueHttpCalls += 1;
      return POST(new NextRequest('http://localhost/api/chat/continue', {
        method: init?.method ?? 'POST',
        headers: init?.headers,
        body: init?.body,
      }));
    }
    modelCalls += 1;
    return sseOk('恢复后的完整回答');
  }) as typeof fetch;

  let continued = 0;
  const root = renderBanner(parent.id, interruption, () => { continued += 1; });
  // Double-click synchronously: the second click must be swallowed by the lock.
  await act(async () => {
    buttonOf(root).props.onClick();
    buttonOf(root).props.onClick();
  });
  await act(async () => { await waitFor(() => continued === 1 && modelCalls >= 1); });
  assert.equal(continueHttpCalls, 1);
  assert.equal(continued, 1);
  assert.equal(modelCalls, 1);
  const pending = getPendingCollect(parent.id);
  if (pending) await pending;
  assert.equal(modelCalls, 1, 'no second model request after completion');
});

test('banner on uncertain orphan child surfaces real reason without partial copy and zero dispatch', async () => {
  const parent = await makeInterruptionParent();
  markInterrupted(parent.db, parent.id, parent.generationId);
  const childId = attachUnstartedChild(parent.db, parent.id, parent.generationId, {
    status: 'uncertain', rejectReason: 'DISPATCH_UNCERTAIN',
  });
  const interruption = readChatInterruptionState(parent.db, parent.id);
  assert.ok(interruption && interruption.generationId === childId);

  const { POST } = await import('../../app/api/chat/continue/route');
  let modelCalls = 0;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : (input as Request)?.url ?? String(input);
    if (url.includes('/api/chat/continue')) {
      return POST(new NextRequest('http://localhost/api/chat/continue', {
        method: init?.method ?? 'POST',
        headers: init?.headers,
        body: init?.body,
      }));
    }
    modelCalls += 1;
    return sseOk('should never run');
  }) as typeof fetch;

  const root = renderBanner(parent.id, interruption, () => { throw new Error('must not succeed'); });
  // Uncertain claim must warn BEFORE any click, not only after 409.
  assert.equal(interruption.claimNeedsManualVerification, true);
  assert.ok(textOf(root).includes('可能已开始派发'));
  await act(async () => { buttonOf(root).props.onClick(); });
  await act(async () => { await waitFor(() => textOf(root).includes('上一步未正常封存')); });
  assert.ok(textOf(root).includes('上一步未正常封存'));
  assert.ok(!textOf(root).includes('部分内容'), 'no partial-output copy for a fragmentless child');
  assert.equal(modelCalls, 0);
});
