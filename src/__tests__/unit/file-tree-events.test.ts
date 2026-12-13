import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DirectoryGroupContent } from '../../components/project/DirectoryGroupContent';
import { shouldHandleFileTreeEvent } from '../../lib/file-tree-events';

describe('file-tree event', () => {
  test('plain refresh events refresh every tree', () => {
    assert.equal(shouldHandleFileTreeEvent(new Event('refresh-file-tree'), 'one', 'all'), true);
  });

  test('instance collapse events only affect the matching tree', () => {
    const event = new CustomEvent('collapse-file-tree', { detail: { instanceId: 'one' } });
    assert.equal(shouldHandleFileTreeEvent(event, 'one', 'instance'), true);
    assert.equal(shouldHandleFileTreeEvent(event, 'two', 'instance'), false);
  });

  test('instance refresh events only affect the matching tree', () => {
    const event = new CustomEvent('refresh-file-tree', { detail: { instanceId: 'one' } });
    assert.equal(shouldHandleFileTreeEvent(event, 'one', 'instance'), true);
    assert.equal(shouldHandleFileTreeEvent(event, 'two', 'instance'), false);
  });

  test('instance-scoped handlers ignore plain refresh events', () => {
    assert.equal(shouldHandleFileTreeEvent(new Event('refresh-file-tree'), 'one', 'instance'), false);
  });

  test('a scoped refresh event refreshes only its tree once', async () => {
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const originalFetch = globalThis.fetch;
    const originalActEnvironment = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    const roots: ReactTestRenderer[] = [];
    const requests: string[] = [];
    const values = new Map<string, string>();
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: new EventTarget() });
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => { values.set(key, value); },
        removeItem: (key: string) => { values.delete(key); },
      },
    });
    globalThis.fetch = (async (input) => {
      requests.push(String(input));
      return Response.json({ tree: [] });
    }) as typeof fetch;

    try {
      await act(async () => {
        for (const instanceId of ['one', 'two']) {
          roots.push(create(createElement(DirectoryGroupContent, {
            instanceId,
            directory: `/${instanceId}`,
            searchQuery: '',
            onFileSelect: () => {},
            isExpanded: false,
          })));
        }
      });
      assert.equal(requests.length, 2);

      await act(async () => {
        window.dispatchEvent(new CustomEvent('refresh-file-tree', { detail: { instanceId: 'one' } }));
      });

      assert.equal(requests.filter((url) => url.includes('dir=%2Fone')).length, 2);
      assert.equal(requests.filter((url) => url.includes('dir=%2Ftwo')).length, 1);

      await act(async () => {
        window.dispatchEvent(new Event('refresh-file-tree'));
      });

      assert.equal(requests.filter((url) => url.includes('dir=%2Fone')).length, 3);
      assert.equal(requests.filter((url) => url.includes('dir=%2Ftwo')).length, 2);
    } finally {
      for (const root of roots) await act(async () => { root.unmount(); });
      globalThis.fetch = originalFetch;
      if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
      else Reflect.deleteProperty(globalThis, 'window');
      if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
      else Reflect.deleteProperty(globalThis, 'localStorage');
      if (originalActEnvironment) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', originalActEnvironment);
      else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    }
  });
});
