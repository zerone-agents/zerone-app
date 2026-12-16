import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { TerminalController } from '../../hooks/useTerminal';

type ModuleLoader = {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};

class FakeXTerm {
  cols = 80;
  rows = 24;
  options: Record<string, unknown>;
  constructor(options: Record<string, unknown>) { this.options = options; }
  loadAddon() {}
  open() {}
  onData() {}
  focus() {}
  dispose() {}
}

class FakeFitAddon {
  fit() {}
}

const nodeRequire = createRequire(import.meta.url);
const moduleLoader = nodeRequire('node:module') as ModuleLoader;
const originalLoad = moduleLoader._load;
moduleLoader._load = (request, parent, isMain) => {
  if (request === '@xterm/xterm') return { Terminal: FakeXTerm };
  if (request === '@xterm/addon-fit') return { FitAddon: FakeFitAddon };
  return originalLoad.call(moduleLoader, request, parent, isMain);
};
let TerminalInstance: typeof import('../../components/terminal/TerminalInstance').TerminalInstance;
try {
  ({ TerminalInstance } = nodeRequire('../../components/terminal/TerminalInstance') as typeof import('../../components/terminal/TerminalInstance'));
} finally {
  moduleLoader._load = originalLoad;
}

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
const originalResizeObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
class FakeResizeObserver {
  observe() {}
  disconnect() {}
}
Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: FakeResizeObserver });
const roots: ReactTestRenderer[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount(); });
  if (originalResizeObserver) Object.defineProperty(globalThis, 'ResizeObserver', originalResizeObserver);
  else Reflect.deleteProperty(globalThis, 'ResizeObserver');
});

function failedTerminal(): TerminalController {
  return {
    isElectron: true,
    available: true,
    connected: false,
    exited: false,
    error: 'spawn failed',
    create: async () => {},
    write: () => {},
    resize: async () => {},
    kill: async () => {},
    setOnData: () => {},
  };
}

test('TerminalInstance delegates error presentation to avoid duplicate retry controls', async () => {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(createElement(TerminalInstance, { terminal: failedTerminal(), active: true }));
  });
  roots.push(root);
  assert.equal(root.root.findAll(node => node.props.role === 'alert').length, 0);
  assert.equal(root.root.findAll(node => node.type === 'button').length, 0);
  assert.ok(root.root.findByProps({ 'data-terminal-surface': true }));
});
