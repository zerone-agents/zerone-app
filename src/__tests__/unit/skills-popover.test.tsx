import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { SkillsPopover } from '../../components/chat/SkillsPopover';
import { CommandListFooterAction } from '../../components/patterns';
import { AppRouterContext } from '../../hooks/useAppRouter';
import type { AppRouter } from '../../lib/workspace-navigation/router-facade';

const originalActEnvironment = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const roots: ReactTestRenderer[] = [];
const noop = () => {};
let locationAssignments: string[];

beforeEach(() => {
  locationAssignments = [];
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: {
        set href(value: string) {
          locationAssignments.push(value);
          this._href = value;
        },
        get href() { return this._href; },
        _href: 'http://localhost/chat/one',
      },
    },
  });
});

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount(); });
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

async function renderPopover(router: AppRouter, onClosePopover: () => void): Promise<ReactTestRenderer> {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(createElement(AppRouterContext.Provider, { value: router },
      createElement(SkillsPopover, {
        popoverMode: 'skill',
        popoverRef: { current: null },
        filteredItems: [{ label: 'compact', value: '/compact', action: 'compact' }],
        selectedIndex: 0,
        popoverFilter: '',
        inputValue: '/',
        triggerPos: 0,
        searchInputRef: { current: null },
        onInsertItem: noop,
        onSetSelectedIndex: noop,
        onSetPopoverFilter: noop,
        onSetInputValue: noop,
        onClosePopover,
        onFocusTextarea: noop,
      })));
  });
  roots.push(root);
  return root;
}

test('manage skills uses the facade and closes only after accepted navigation', async () => {
  const pushes: string[] = [];
  let closeCalls = 0;
  const root = await renderPopover(baseRouter({
    push: href => { pushes.push(href); return true; },
  }), () => { closeCalls += 1; });

  await act(async () => { root.root.findByType(CommandListFooterAction).props.onClick(); });

  assert.deepEqual(pushes, ['/skills']);
  assert.equal(closeCalls, 1);
  assert.deepEqual(locationAssignments, []);
});

test('manage skills keeps the popover open when navigation is rejected', async () => {
  let closeCalls = 0;
  const root = await renderPopover(baseRouter({ push: () => false }), () => { closeCalls += 1; });

  await act(async () => { root.root.findByType(CommandListFooterAction).props.onClick(); });

  assert.equal(closeCalls, 0);
  assert.deepEqual(locationAssignments, []);
});
