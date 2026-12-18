import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createElement } from 'react';
import { createRequire } from 'node:module';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

type ModuleLoader = {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};

type PanelProps = {
  onFullscreenChange?: (fullscreen: boolean) => void;
  onActualWidthChange?: (width: number) => void;
};

const nodeRequire = createRequire(import.meta.url);
const moduleLoader = nodeRequire('node:module') as ModuleLoader;
const originalLoad = moduleLoader._load;
let panelProps: PanelProps = {};

const RightWorkspacePanel = (props: PanelProps) => {
  panelProps = props;
  return createElement('div', { 'data-mock-workspace-panel': true });
};

moduleLoader._load = (request, parent, isMain) => {
  if (request === 'next/navigation') {
    return { useSelectedLayoutSegment: () => 'session' };
  }
  if (request === '@/components/workspace/RightWorkspacePanel') {
    return { RightWorkspacePanel };
  }
  return originalLoad.call(moduleLoader, request, parent, isMain);
};

let ChatSessionShell: typeof import('../../components/chat/ChatSessionShell').ChatSessionShell;
try {
  ({ ChatSessionShell } = nodeRequire('../../components/chat/ChatSessionShell') as typeof import('../../components/chat/ChatSessionShell'));
} finally {
  moduleLoader._load = originalLoad;
}

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });

const originalResizeObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
class FakeResizeObserver {
  observe() {}
  disconnect() {}
}
globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;

let containerWidth = 1000;

beforeEach(() => {
  containerWidth = 1000;
  panelProps = {};
});

function renderShell(): ReactTestRenderer {
  let root!: ReactTestRenderer;
  act(() => {
    root = create(
      createElement(
        ChatSessionShell,
        null,
        createElement('div', { 'data-testid': 'conversation-content' }, 'CUI'),
      ),
      {
        createNodeMock: element => (
          (element.props as Record<string, unknown>)['data-chat-session-shell']
            ? { getBoundingClientRect: () => ({ width: containerWidth, height: 800 }) }
            : null
        ),
      },
    );
  });
  return root;
}

function shellLayout(root: ReactTestRenderer) {
  const shell = root.root.findByProps({ 'data-chat-session-shell': true });
  const pane = root.root.findByProps({ 'data-conversation-pane': true });
  const workspace = root.root.findByProps({ 'data-workspace-slot': true });
  return {
    columns: shell.props.style.gridTemplateColumns,
    visible: pane.props['data-conversation-visible'],
    paneOpacity: pane.props.style.opacity,
    paneClassName: pane.props.className as string,
    workspaceClassName: workspace.props.className as string,
  };
}

test('grows the conversation pane before revealing its content at the minimum width', () => {
  const root = renderShell();
  try {
    const initial = shellLayout(root);
    assert.equal(initial.columns, 'minmax(320px, 1fr) auto');
    assert.equal(initial.visible, true);
    assert.equal(initial.paneOpacity, 1);
    assert.match(initial.workspaceClassName, /col-start-2/);

    act(() => panelProps.onFullscreenChange?.(true));
    assert.equal(shellLayout(root).visible, false);
    assert.equal(shellLayout(root).columns, 'minmax(0, 1fr)');
    assert.equal(shellLayout(root).paneClassName.split(/\s+/).includes('hidden'), true);
    assert.match(shellLayout(root).workspaceClassName, /col-start-1/);

    act(() => panelProps.onFullscreenChange?.(false));
    assert.equal(shellLayout(root).visible, false);
    assert.equal(shellLayout(root).columns, 'minmax(0, 1fr) auto');
    assert.equal(shellLayout(root).paneClassName.split(/\s+/).includes('hidden'), false);
    assert.equal(shellLayout(root).paneOpacity, 0);
    assert.match(shellLayout(root).workspaceClassName, /col-start-2/);

    act(() => panelProps.onActualWidthChange?.(700));
    assert.equal(shellLayout(root).visible, false, '300px available must keep content transparent');
    assert.equal(shellLayout(root).paneOpacity, 0);

    act(() => panelProps.onActualWidthChange?.(680));
    assert.equal(shellLayout(root).visible, true, '320px available must reveal');
    assert.equal(shellLayout(root).columns, 'minmax(320px, 1fr) auto');
    assert.equal(shellLayout(root).paneOpacity, 1);
    assert.match(shellLayout(root).workspaceClassName, /col-start-2/);
    assert.match(shellLayout(root).paneClassName, /transition-opacity/);
    assert.match(shellLayout(root).paneClassName, /duration-200/);
    assert.match(shellLayout(root).paneClassName, /ease-linear/);
  } finally {
    act(() => root.unmount());
  }
});

test('re-hides immediately when fullscreen is entered during restore', () => {
  const root = renderShell();
  try {
    act(() => panelProps.onFullscreenChange?.(true));
    act(() => panelProps.onFullscreenChange?.(false));
    act(() => panelProps.onActualWidthChange?.(750));
    assert.equal(shellLayout(root).visible, false);

    act(() => panelProps.onFullscreenChange?.(true));
    assert.equal(shellLayout(root).visible, false);
    assert.equal(shellLayout(root).columns, 'minmax(0, 1fr)');
    assert.match(shellLayout(root).workspaceClassName, /col-start-1/);
  } finally {
    act(() => root.unmount());
  }
});

test.after(() => {
  if (originalResizeObserver) Object.defineProperty(globalThis, 'ResizeObserver', originalResizeObserver);
  else Reflect.deleteProperty(globalThis, 'ResizeObserver');
});