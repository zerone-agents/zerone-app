import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AppLink } from '../../components/layout/AppLink';
import { AppRouterContext } from '../../hooks/useAppRouter';
import type { AppRouter } from '../../lib/workspace-navigation/router-facade';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const roots: ReactTestRenderer[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount(); });
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

function routerWithPush(push: (href: string) => boolean): AppRouter {
  return {
    push,
    replace: () => true,
    back() {},
    forward() {},
    refresh() {},
    prefetch() {},
    confirm: () => null,
  };
}

function clickEvent() {
  return {
    button: 0,
    defaultPrevented: false,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    preventDefault() { this.defaultPrevented = true; },
  };
}

test('AppLink routes through the facade once and runs side effects only after acceptance', async () => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { href: 'http://localhost/chat/one', origin: 'http://localhost' } } });
  const calls: string[] = [];
  let navigations = 0;
  const router = routerWithPush(href => { calls.push(href); navigations += 1; return true; });
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(createElement(AppRouterContext.Provider, { value: router },
      createElement(AppLink, { href: '/settings', onNavigate: () => { navigations += 1; } }, 'Settings')));
  });
  roots.push(root);

  const event = clickEvent();
  await act(async () => { root.root.findByType('a').props.onClick(event); });
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(calls, ['/settings']);
  assert.equal(navigations, 2, 'one router call and one post-accept side effect');
});

test('AppLink does not navigate or run side effects when the facade rejects', async () => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { href: 'http://localhost/chat/one', origin: 'http://localhost' } } });
  let sideEffects = 0;
  const router = routerWithPush(() => false);
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(createElement(AppRouterContext.Provider, { value: router },
      createElement(AppLink, { href: '/settings', onNavigate: () => { sideEffects += 1; } }, 'Settings')));
  });
  roots.push(root);

  await act(async () => { root.root.findByType('a').props.onClick(clickEvent()); });
  assert.equal(sideEffects, 0);
});
