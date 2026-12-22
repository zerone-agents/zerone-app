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
  onGridContributionChange?: (width: number) => void;
};

const nodeRequire = createRequire(import.meta.url);
const moduleLoader = nodeRequire('node:module') as ModuleLoader;
const originalLoad = moduleLoader._load;
let panelProps: PanelProps = {};
let selectedSegment: string | null = 'session';

const RightWorkspacePanel = (props: PanelProps) => {
  panelProps = props;
  return createElement('div', { 'data-mock-workspace-panel': true });
};

moduleLoader._load = (request, parent, isMain) => {
  if (request === 'next/navigation') {
    return { useSelectedLayoutSegment: () => selectedSegment };
  }
  if (request === '@/components/workspace/RightWorkspacePanel') {
    return { RightWorkspacePanel };
  }
  if (request === '@/components/workspace/WorkspaceHeaderControls') {
    return { WorkspaceHeaderControls: () => null };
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
const resizeObservers: FakeResizeObserver[] = [];
class FakeResizeObserver {
  element: Element | null = null;
  disconnected = false;

  constructor(private readonly callback: ResizeObserverCallback) {
    resizeObservers.push(this);
  }

  observe(element: Element) {
    this.element = element;
  }

  disconnect() {
    this.disconnected = true;
  }

  trigger() {
    this.callback([], this as unknown as ResizeObserver);
  }
}
globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;

const originalRequestAnimationFrame = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
const originalCancelAnimationFrame = Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame');
let nextAnimationFrameId = 1;
const animationFrames = new Map<number, FrameRequestCallback>();

globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => {
  const id = nextAnimationFrameId++;
  animationFrames.set(id, callback);
  return id;
}) as typeof requestAnimationFrame;

globalThis.cancelAnimationFrame = ((id: number) => {
  animationFrames.delete(id);
}) as typeof cancelAnimationFrame;

function runAnimationFrame() {
  const callbacks = [...animationFrames.values()];
  animationFrames.clear();
  act(() => {
    for (const callback of callbacks) callback(0);
  });
}

let containerWidth = 1000;
let shellNode: { clientWidth: number } | null = null;

beforeEach(() => {
  containerWidth = 1000;
  panelProps = {};
  shellNode = null;
  resizeObservers.length = 0;
  selectedSegment = 'session';
  animationFrames.clear();
  nextAnimationFrameId = 1;
});

function shellElement() {
  return createElement(
    ChatSessionShell,
    null,
    createElement('div', { 'data-testid': 'conversation-content' }, 'CUI'),
  );
}

function rerenderShell(root: ReactTestRenderer) {
  act(() => root.update(shellElement()));
}

function renderShell(initialWorkspaceWidth = 640): ReactTestRenderer {
  let root!: ReactTestRenderer;
  act(() => {
    root = create(
      shellElement(),
      {
        createNodeMock: element => {
          if (!(element.props as Record<string, unknown>)['data-chat-session-shell']) return null;
          const node = {
            get clientWidth() { return containerWidth; },
            getBoundingClientRect: () => ({ width: containerWidth + 2, height: 800 }),
          };
          shellNode = node;
          return node;
        },
      },
    );
  });
  reportWorkspaceWidth(initialWorkspaceWidth);
  return root;
}

function reportWorkspaceWidth(width: number) {
  act(() => panelProps.onGridContributionChange?.(width));
}

function shellLayout(root: ReactTestRenderer) {
  const shell = root.root.findByProps({ 'data-chat-session-shell': true });
  const pane = root.root.findByProps({ 'data-conversation-pane': true });
  const workspace = root.root.findByProps({ 'data-workspace-slot': true });
  return {
    columns: shell.props.style.gridTemplateColumns,
    visible: pane.props['data-conversation-visible'],
    ariaHidden: pane.props['aria-hidden'],
    inert: pane.props.inert,
    paneOpacity: pane.props.style.opacity,
    paneClassName: pane.props.className as string,
    workspaceClassName: workspace.props.className as string,
  };
}

function enterRestoring(root: ReactTestRenderer, fullscreenWidth = containerWidth) {
  act(() => panelProps.onFullscreenChange?.(true));
  reportWorkspaceWidth(fullscreenWidth);
  act(() => panelProps.onFullscreenChange?.(false));
  assert.equal(shellLayout(root).visible, false);
}

test('grows the conversation pane before revealing its content at the minimum width', () => {
  const root = renderShell();
  try {
    const initial = shellLayout(root);
    assert.equal(initial.columns, 'minmax(320px, 1fr) auto');
    assert.equal(initial.visible, true);
    assert.equal(initial.ariaHidden, false);
    assert.equal(initial.inert, false);
    assert.equal(initial.paneOpacity, 1);
    assert.equal(initial.paneClassName.split(/\s+/).includes('overflow-visible'), true);
    assert.equal(initial.paneClassName.split(/\s+/).includes('overflow-hidden'), false);
    assert.equal(initial.paneClassName.split(/\s+/).includes('relative'), true);
    assert.equal(initial.paneClassName.split(/\s+/).includes('z-30'), true);
    assert.match(initial.workspaceClassName, /col-start-2/);

    enterRestoring(root);
    const restoring = shellLayout(root);
    assert.equal(restoring.columns, 'minmax(0, 1fr) auto');
    assert.equal(restoring.paneClassName.split(/\s+/).includes('hidden'), false);
    assert.equal(restoring.paneClassName.split(/\s+/).includes('overflow-hidden'), true);
    assert.equal(restoring.paneClassName.split(/\s+/).includes('overflow-visible'), false);
    assert.equal(restoring.ariaHidden, true);
    assert.equal(restoring.inert, true);
    assert.equal(restoring.paneOpacity, 0);
    assert.match(restoring.workspaceClassName, /col-start-2/);

    reportWorkspaceWidth(700);
    assert.equal(shellLayout(root).visible, false, '300px available must keep content inert');
    assert.equal(shellLayout(root).paneOpacity, 0);

    runAnimationFrame();
    assert.equal(shellLayout(root).paneOpacity, 0, 'the first frame only establishes the transparent baseline');

    runAnimationFrame();
    assert.equal(shellLayout(root).paneOpacity, 1, 'the second frame starts the fade before the 320px threshold');
    assert.equal(shellLayout(root).visible, false);
    assert.equal(shellLayout(root).inert, true);

    reportWorkspaceWidth(680);
    const visible = shellLayout(root);
    assert.equal(visible.visible, true, '320px available must enable interaction');
    assert.equal(visible.columns, 'minmax(320px, 1fr) auto');
    assert.equal(visible.ariaHidden, false);
    assert.equal(visible.inert, false);
    assert.equal(visible.paneOpacity, 1);
    assert.equal(visible.paneClassName.split(/\s+/).includes('overflow-visible'), true);
    assert.equal(visible.paneClassName.split(/\s+/).includes('overflow-hidden'), false);
    assert.match(visible.workspaceClassName, /col-start-2/);
    assert.match(visible.paneClassName, /transition-opacity/);
    assert.match(visible.paneClassName, /duration-200/);
    assert.match(visible.paneClassName, /ease-linear/);
    assert.match(visible.paneClassName, /motion-reduce:transition-none/);

    act(() => panelProps.onFullscreenChange?.(true));
    assert.equal(shellLayout(root).ariaHidden, true);
    assert.equal(shellLayout(root).inert, true);
    assert.equal(shellLayout(root).columns, 'minmax(0, 1fr)');
    assert.equal(shellLayout(root).paneClassName.split(/\s+/).includes('hidden'), true);
    assert.match(shellLayout(root).workspaceClassName, /col-start-1/);
  } finally {
    act(() => root.unmount());
  }
  assert.equal(resizeObservers[0].element, shellNode);
  assert.equal(resizeObservers[0].disconnected, true);
});

test('reveals after restore when fullscreen never committed', () => {
  const root = renderShell(640);
  try {
    act(() => {
      panelProps.onFullscreenChange?.(true);
      panelProps.onFullscreenChange?.(false);
    });
    assert.equal(shellLayout(root).visible, true);
    assert.equal(shellLayout(root).inert, false);
    assert.equal(shellLayout(root).paneOpacity, 1);
    assert.equal(animationFrames.size, 0);
  } finally {
    act(() => root.unmount());
  }
});

test('measures fresh panel width before revealing after a committed rapid restore', () => {
  const root = renderShell(640);
  try {
    act(() => panelProps.onFullscreenChange?.(true));
    reportWorkspaceWidth(1000);
    act(() => panelProps.onFullscreenChange?.(false));
    assert.equal(shellLayout(root).visible, false, 'stale normal width must not reveal over a fullscreen slot');

    reportWorkspaceWidth(680);
    assert.equal(shellLayout(root).visible, true);
    assert.equal(shellLayout(root).paneOpacity, 0);

    runAnimationFrame();
    runAnimationFrame();
    assert.equal(shellLayout(root).paneOpacity, 1);
  } finally {
    act(() => root.unmount());
  }
});

test('re-hides immediately when fullscreen is entered during restore', () => {
  const root = renderShell();
  try {
    enterRestoring(root);
    runAnimationFrame();
    reportWorkspaceWidth(750);
    assert.equal(shellLayout(root).visible, false);

    act(() => panelProps.onFullscreenChange?.(true));
    assert.equal(shellLayout(root).visible, false);
    assert.equal(shellLayout(root).columns, 'minmax(0, 1fr)');
    assert.equal(shellLayout(root).paneOpacity, 0);
    assert.equal(animationFrames.size, 0);
    assert.match(shellLayout(root).workspaceClassName, /col-start-1/);
  } finally {
    act(() => root.unmount());
  }
});

test('uses content-box width and re-evaluates when the shell observer fires', () => {
  containerWidth = 998;
  const root = renderShell();
  try {
    enterRestoring(root, 998);
    reportWorkspaceWidth(680);
    assert.equal(shellLayout(root).visible, false, '318px of content-box space must stay hidden');

    containerWidth = 1000;
    act(() => resizeObservers[0].trigger());
    assert.equal(shellLayout(root).visible, true, 'the observer must reveal at 320px without another panel callback');
    assert.equal(shellLayout(root).paneOpacity, 0);
    runAnimationFrame();
    runAnimationFrame();
    assert.equal(shellLayout(root).paneOpacity, 1);
  } finally {
    act(() => root.unmount());
  }
});

test('uses live shell width when the panel callback precedes the shell observer', () => {
  const root = renderShell();
  try {
    enterRestoring(root);
    containerWidth = 800;
    reportWorkspaceWidth(680);
    assert.equal(shellLayout(root).visible, false, 'a stale 1000px shell width must not reveal at 120px real space');

    act(() => resizeObservers[0].trigger());
    assert.equal(shellLayout(root).visible, false, 'the later shell observer must keep the conversation hidden');
  } finally {
    act(() => root.unmount());
  }
});

test('reveals the conversation when the workspace closes during restore', () => {
  containerWidth = 400;
  const root = renderShell(0);
  try {
    enterRestoring(root, 400);
    reportWorkspaceWidth(0);
    assert.equal(shellLayout(root).visible, true);
    assert.equal(shellLayout(root).inert, false);
    assert.equal(shellLayout(root).paneOpacity, 0);
    runAnimationFrame();
    runAnimationFrame();
    assert.equal(shellLayout(root).paneOpacity, 1);
  } finally {
    act(() => root.unmount());
  }
});

test('finishes the fade when the 320px threshold arrives before the second frame', () => {
  const root = renderShell();
  try {
    enterRestoring(root);
    reportWorkspaceWidth(680);
    assert.equal(shellLayout(root).visible, true);
    assert.equal(shellLayout(root).paneOpacity, 0);

    runAnimationFrame();
    assert.equal(shellLayout(root).paneOpacity, 0);

    runAnimationFrame();
    assert.equal(shellLayout(root).visible, true);
    assert.equal(shellLayout(root).paneOpacity, 1);
  } finally {
    act(() => root.unmount());
  }
});

test('starts a fresh transparent baseline when a new restore begins', () => {
  const root = renderShell();
  try {
    enterRestoring(root);
    runAnimationFrame();
    assert.equal(animationFrames.size, 1);

    act(() => panelProps.onFullscreenChange?.(true));
    assert.equal(animationFrames.size, 0);
    act(() => panelProps.onFullscreenChange?.(false));
    assert.equal(shellLayout(root).paneOpacity, 0);
    assert.equal(animationFrames.size, 1);

    runAnimationFrame();
    assert.equal(shellLayout(root).paneOpacity, 0);
    runAnimationFrame();
    assert.equal(shellLayout(root).paneOpacity, 1);
  } finally {
    act(() => root.unmount());
  }
});

test('fades without width growth when overlay restore immediately satisfies the threshold', () => {
  containerWidth = 400;
  const root = renderShell(0);
  try {
    enterRestoring(root, 400);
    reportWorkspaceWidth(0);
    assert.equal(shellLayout(root).visible, true);
    assert.equal(shellLayout(root).paneOpacity, 0);

    runAnimationFrame();
    runAnimationFrame();
    assert.equal(shellLayout(root).visible, true);
    assert.equal(shellLayout(root).paneOpacity, 1);
  } finally {
    act(() => root.unmount());
  }
});

test('resets a cancelled restore when leaving and re-entering a session', () => {
  const root = renderShell();
  try {
    enterRestoring(root);
    runAnimationFrame();

    selectedSegment = null;
    rerenderShell(root);
    assert.equal(animationFrames.size, 0);

    selectedSegment = 'session';
    rerenderShell(root);
    assert.equal(shellLayout(root).visible, true);
    assert.equal(shellLayout(root).inert, false);
    assert.equal(shellLayout(root).paneOpacity, 1);
  } finally {
    act(() => root.unmount());
  }
});

test('restores fullscreen state after leaving and re-entering a session', () => {
  const root = renderShell();
  try {
    act(() => panelProps.onFullscreenChange?.(true));
    assert.equal(shellLayout(root).paneOpacity, 0);

    selectedSegment = null;
    rerenderShell(root);
    selectedSegment = 'session';
    rerenderShell(root);

    assert.equal(shellLayout(root).visible, false);
    assert.equal(shellLayout(root).inert, true);
    assert.equal(shellLayout(root).paneOpacity, 0);
    assert.equal(shellLayout(root).columns, 'minmax(0, 1fr)');
  } finally {
    act(() => root.unmount());
  }
});

test('cancels a pending restore frame on unmount', () => {
  const root = renderShell();
  enterRestoring(root);
  runAnimationFrame();
  assert.equal(animationFrames.size, 1);

  act(() => root.unmount());
  assert.equal(animationFrames.size, 0);
});

test.after(() => {
  if (originalResizeObserver) Object.defineProperty(globalThis, 'ResizeObserver', originalResizeObserver);
  else Reflect.deleteProperty(globalThis, 'ResizeObserver');
  if (originalRequestAnimationFrame) Object.defineProperty(globalThis, 'requestAnimationFrame', originalRequestAnimationFrame);
  else Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
  if (originalCancelAnimationFrame) Object.defineProperty(globalThis, 'cancelAnimationFrame', originalCancelAnimationFrame);
  else Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
});
