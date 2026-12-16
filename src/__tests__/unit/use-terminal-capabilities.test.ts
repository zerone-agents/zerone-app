import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { useTerminalCapabilities } from '../../hooks/useTerminalCapabilities';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const roots: ReactTestRenderer[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount(); });
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

async function renderCapability() {
  let available: boolean | undefined;
  function Harness() {
    const current = useTerminalCapabilities();
    useEffect(() => { available = current; }, [current]);
    return null;
  }
  let root!: ReactTestRenderer;
  await act(async () => { root = create(createElement(Harness)); });
  roots.push(root);
  return { get available() { return available; }, root };
}

test('terminal capabilities fail closed without Electron IPC', async () => {
  globalThis.window = {} as Window & typeof globalThis;
  const harness = await renderCapability();
  assert.equal(harness.available, false);
});

test('terminal capabilities expose a successful availability query', async () => {
  globalThis.window = {
    electronAPI: { terminal: { getCapabilities: async () => ({ available: true }) } },
  } as unknown as Window & typeof globalThis;
  const harness = await renderCapability();
  assert.equal(harness.available, true);
});

test('terminal capabilities fail closed when the query rejects', async () => {
  globalThis.window = {
    electronAPI: { terminal: { getCapabilities: async () => { throw new Error('IPC unavailable'); } } },
  } as unknown as Window & typeof globalThis;
  const harness = await renderCapability();
  assert.equal(harness.available, false);
});

test('terminal capabilities ignore a query that settles after unmount', async () => {
  let resolve!: (value: { available: boolean }) => void;
  globalThis.window = {
    electronAPI: { terminal: { getCapabilities: () => new Promise<{ available: boolean }>(r => { resolve = r; }) } },
  } as unknown as Window & typeof globalThis;
  const harness = await renderCapability();
  await act(async () => { harness.root.unmount(); });
  roots.pop();
  await act(async () => { resolve({ available: true }); await Promise.resolve(); });
  assert.equal(harness.available, false);
});
