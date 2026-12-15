import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { ForkButton } from '../../components/chat/message-actions';
import { AppRouterContext } from '../../hooks/useAppRouter';
import type { AppRouter } from '../../lib/workspace-navigation/router-facade';
import type { NavigationApproval } from '../../lib/workspace-navigation/approval';
import type { MessageIdentity } from '../../lib/session-store/types';

const originalActEnvironment = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
const originalFetch = globalThis.fetch;
const roots: ReactTestRenderer[] = [];
const noop = () => {};
const source: MessageIdentity = {
  sessionId: 'sdk-session',
  branchId: 'branch-1',
  messageId: 'message-1',
  recordId: 'record-1',
};

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
});

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount(); });
  globalThis.fetch = originalFetch;
  if (originalActEnvironment) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', originalActEnvironment);
  else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
});

function baseRouter(overrides: Partial<AppRouter>): AppRouter {
  return {
    back: noop,
    forward: noop,
    refresh: noop,
    push: () => true,
    replace: () => true,
    prefetch: noop,
    confirm: () => null,
    ...overrides,
  };
}

async function renderForkButton(router: AppRouter): Promise<ReactTestRenderer> {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(createElement(AppRouterContext.Provider, { value: router },
      createElement(ForkButton, { sessionId: 'app-session', source })));
  });
  roots.push(root);
  return root;
}

test('fork confirmation rejection happens before the server request', async () => {
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return Response.json({ success: true, newSessionId: 'forked' });
  };
  let confirmCalls = 0;
  const root = await renderForkButton(baseRouter({
    confirm: () => { confirmCalls += 1; return null; },
  }));

  await act(async () => { root.root.findByType('button').props.onClick(); });

  assert.equal(confirmCalls, 1);
  assert.equal(fetchCalls, 0);
  assert.equal(root.root.findByType('button').props.disabled, false);
});

test('fork consumes the pre-request approval and resets loading when navigation is rejected', async () => {
  const calls: string[] = [];
  const approval = { consumed: false } as NavigationApproval;
  let pushedWith: unknown;
  globalThis.fetch = async () => {
    calls.push('fetch');
    return Response.json({ success: true, newSessionId: 'forked' });
  };
  const root = await renderForkButton(baseRouter({
    confirm: (intent) => {
      calls.push('confirm');
      assert.deepEqual(intent, { operation: 'push', pathPrefix: '/chat/' });
      return approval;
    },
    push: (href, options) => {
      calls.push('push');
      assert.equal(href, '/chat/forked');
      pushedWith = options?.approval;
      return false;
    },
  }));

  await act(async () => { root.root.findByType('button').props.onClick(); });

  assert.deepEqual(calls, ['confirm', 'fetch', 'push']);
  assert.equal(pushedWith, approval);
  assert.equal(root.root.findByType('button').props.disabled, false);
});
