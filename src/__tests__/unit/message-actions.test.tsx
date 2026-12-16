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
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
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
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      location: { href: 'http://localhost/chat/app-session', origin: 'http://localhost' },
    }),
  });
});

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount(); });
  globalThis.fetch = originalFetch;
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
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

function forkButtonElement(router: AppRouter, sessionId = 'app-session') {
  return createElement(AppRouterContext.Provider, { value: router },
    createElement(ForkButton, { sessionId, source }));
}

async function renderForkButton(router: AppRouter, sessionId = 'app-session'): Promise<ReactTestRenderer> {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(forkButtonElement(router, sessionId));
  });
  roots.push(root);
  return root;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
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
      assert.equal(intent.operation, 'push');
      assert.equal(intent.pathPrefix, '/chat/');
      assert.equal(typeof intent.isActive, 'function');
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

test('fork completion cannot navigate after the source session changes', async () => {
  const response = deferred<Response>();
  let pushCalls = 0;
  let fetchSignal: AbortSignal | null | undefined;
  globalThis.fetch = async (_input, init) => {
    fetchSignal = init?.signal;
    return response.promise;
  };
  const approval = { consumed: false } as NavigationApproval;
  const router = baseRouter({
    confirm: () => approval,
    push: () => { pushCalls += 1; return true; },
  });
  const root = await renderForkButton(router, 'app-session');
  let clickPromise!: Promise<void>;
  await act(async () => { clickPromise = root.root.findByType('button').props.onClick(); });

  await act(async () => { root.update(forkButtonElement(router, 'other-session')); });
  assert.equal(fetchSignal?.aborted, true, 'changing source session aborts the pending request');

  await act(async () => {
    response.resolve(Response.json({ success: true, newSessionId: 'forked' }));
    await clickPromise;
  });

  assert.equal(pushCalls, 0);
});

test('fork completion cannot navigate after the button unmounts', async () => {
  const response = deferred<Response>();
  let pushCalls = 0;
  let fetchSignal: AbortSignal | null | undefined;
  globalThis.fetch = async (_input, init) => {
    fetchSignal = init?.signal;
    return response.promise;
  };
  const approval = { consumed: false } as NavigationApproval;
  const router = baseRouter({
    confirm: () => approval,
    push: () => { pushCalls += 1; return true; },
  });
  const root = await renderForkButton(router);
  let clickPromise!: Promise<void>;
  await act(async () => { clickPromise = root.root.findByType('button').props.onClick(); });

  roots.splice(roots.indexOf(root), 1);
  await act(async () => { root.unmount(); });
  assert.equal(fetchSignal?.aborted, true, 'unmount aborts the pending request');

  await act(async () => {
    response.resolve(Response.json({ success: true, newSessionId: 'forked' }));
    await clickPromise;
  });

  assert.equal(pushCalls, 0);
});

test('fork completion cannot notify or navigate after the live URL changes before React commits', async () => {
  const response = deferred<Response>();
  let pushCalls = 0;
  let createdEvents = 0;
  window.addEventListener('session-created', () => { createdEvents += 1; });
  globalThis.fetch = async () => response.promise;
  const approval = { consumed: false } as NavigationApproval;
  const router = baseRouter({
    confirm: () => approval,
    push: () => { pushCalls += 1; return true; },
  });
  const root = await renderForkButton(router);
  let clickPromise!: Promise<void>;
  await act(async () => { clickPromise = root.root.findByType('button').props.onClick(); });

  window.location.href = 'http://localhost/chat/other-session';
  await act(async () => {
    response.resolve(Response.json({ success: true, newSessionId: 'forked' }));
    await clickPromise;
  });

  assert.equal(createdEvents, 0);
  assert.equal(pushCalls, 0);
});
