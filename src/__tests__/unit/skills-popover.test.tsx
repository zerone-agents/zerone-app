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

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: { href: 'http://localhost/chat/one' },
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

function baseRouter(): AppRouter {
  return {
    back: noop,
    forward: noop,
    refresh: noop,
    push: () => true,
    replace: () => true,
    prefetch: noop,
    confirm: () => null,
  };
}

async function renderPopover(router: AppRouter): Promise<ReactTestRenderer> {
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
        onClosePopover: noop,
        onFocusTextarea: noop,
      })));
  });
  roots.push(root);
  return root;
}

test('skills popover keeps slash commands and omits the removed manage skills footer action', async () => {
  const root = await renderPopover(baseRouter());

  assert.equal(root.root.findAllByType(CommandListFooterAction).length, 0);
  assert.ok(JSON.stringify(root.toJSON()).includes('compact'));
});
