import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { initialState, workspaceReducer } from '../../lib/workspace/reducer';
import type { WorkspaceState, WorkspaceTab } from '../../lib/workspace/types';

function fileTab(id: string, path: string): WorkspaceTab {
  return {
    id,
    kind: 'file',
    title: path.split('/').pop() || 'file',
    state: { currentPath: path, mode: 'file', revision: null, treeVisible: true },
  };
}

describe('workspace reducer', () => {
  it('starts closed with the requested layout defaults', () => {
    assert.deepEqual(initialState, {
      open: false,
      tabs: [],
      activeTabId: null,
      width: 640,
      fileTreeWidth: 200,
    });
  });

  it('opens, closes, toggles, and restores the workspace', () => {
    const opened = workspaceReducer(initialState, { type: 'workspace/open' });
    assert.equal(opened.open, true);
    const closed = workspaceReducer(opened, { type: 'workspace/close' });
    assert.equal(closed.open, false);
    assert.equal(workspaceReducer(closed, { type: 'workspace/toggle' }).open, true);

    const restored: WorkspaceState = {
      ...initialState,
      open: true,
      tabs: [{ id: 'browser', kind: 'browser', title: 'browser:1', state: {} }],
      activeTabId: 'browser',
    };
    assert.deepEqual(workspaceReducer(initialState, { type: 'workspace/restore', state: restored }), restored);
  });

  it('appends peer Tabs and activates each newly created Tab', () => {
    let state = workspaceReducer(initialState, {
      type: 'tab/create',
      tab: fileTab('file', '/repo/a.ts'),
    });
    state = workspaceReducer(state, {
      type: 'tab/create',
      tab: { id: 'browser', kind: 'browser', title: 'browser:1', state: {} },
    });
    state = workspaceReducer(state, {
      type: 'tab/create',
      tab: { id: 'terminal', kind: 'terminal', title: 'terminal:1', state: {} },
    });
    assert.deepEqual(state.tabs.map(tab => [tab.id, tab.kind]), [
      ['file', 'file'],
      ['browser', 'browser'],
      ['terminal', 'terminal'],
    ]);
    assert.equal(state.activeTabId, 'terminal');
  });

  it('activates only an existing Tab', () => {
    let state = workspaceReducer(initialState, {
      type: 'tab/create',
      tab: { id: 'one', kind: 'browser', title: 'browser:1', state: {} },
    });
    state = workspaceReducer(state, {
      type: 'tab/create',
      tab: { id: 'two', kind: 'terminal', title: 'terminal:1', state: {} },
    });
    const activated = workspaceReducer(state, { type: 'tab/activate', tabId: 'one' });
    assert.equal(activated.activeTabId, 'one');
    assert.strictEqual(workspaceReducer(activated, { type: 'tab/activate', tabId: 'missing' }), activated);
  });

  it('activates the previous neighbor after closing the active Tab', () => {
    let state: WorkspaceState = {
      ...initialState,
      open: true,
      tabs: [
        { id: 'one', kind: 'browser', title: 'browser:1', state: {} },
        { id: 'two', kind: 'browser', title: 'browser:2', state: {} },
        { id: 'three', kind: 'terminal', title: 'terminal:1', state: {} },
      ],
      activeTabId: 'two',
    };
    state = workspaceReducer(state, { type: 'tab/close', tabId: 'two' });
    assert.deepEqual(state.tabs.map(tab => tab.id), ['one', 'three']);
    assert.equal(state.activeTabId, 'one');

    state = { ...state, activeTabId: 'three' };
    state = workspaceReducer(state, { type: 'tab/close', tabId: 'one' });
    assert.equal(state.activeTabId, 'three');
    state = workspaceReducer(state, { type: 'tab/close', tabId: 'three' });
    assert.equal(state.open, false);
    assert.equal(state.activeTabId, null);
    assert.deepEqual(state.tabs, []);
  });

  it('selects the next neighbor when the first active Tab closes', () => {
    const state: WorkspaceState = {
      ...initialState,
      open: true,
      tabs: [
        { id: 'one', kind: 'browser', title: 'browser:1', state: {} },
        { id: 'two', kind: 'browser', title: 'browser:2', state: {} },
      ],
      activeTabId: 'one',
    };
    const next = workspaceReducer(state, { type: 'tab/close', tabId: 'one' });
    assert.equal(next.activeTabId, 'two');
    assert.equal(next.open, true);
  });

  it('changes only the target file Tab and recomputes its title on selection', () => {
    const first = fileTab('one', '/repo/a.ts');
    const second = fileTab('two', '/repo/b.ts');
    let state = workspaceReducer(initialState, { type: 'tab/create', tab: first });
    state = workspaceReducer(state, { type: 'tab/create', tab: second });
    const next = workspaceReducer(state, {
      type: 'file/select',
      tabId: 'one',
      selection: { currentPath: '/repo/nested/c.ts', mode: 'diff', revision: 'abc' },
    });
    assert.deepEqual(next.tabs[0], {
      id: 'one',
      kind: 'file',
      title: 'c.ts',
      state: { currentPath: '/repo/nested/c.ts', mode: 'diff', revision: 'abc', treeVisible: true },
    });
    assert.strictEqual(next.tabs[1], second);

    const cleared = workspaceReducer(next, {
      type: 'file/select',
      tabId: 'one',
      selection: { currentPath: null, mode: 'file', revision: null },
    });
    assert.equal(cleared.tabs[0].title, 'file');
    assert.deepEqual(cleared.tabs[0].kind === 'file' ? cleared.tabs[0].state : null, {
      currentPath: null, mode: 'file', revision: null, treeVisible: true,
    });
  });

  it('updates tree visibility only on the target file Tab', () => {
    const browser: WorkspaceTab = { id: 'browser', kind: 'browser', title: 'browser:1', state: {} };
    let state = workspaceReducer(initialState, { type: 'tab/create', tab: fileTab('file', '/repo/a.ts') });
    state = workspaceReducer(state, { type: 'tab/create', tab: browser });
    const next = workspaceReducer(state, { type: 'file/tree-visible', tabId: 'file', visible: false });
    assert.equal(next.tabs[0].kind === 'file' && next.tabs[0].state.treeVisible, false);
    assert.strictEqual(next.tabs[1], browser);
    assert.strictEqual(workspaceReducer(next, { type: 'file/tree-visible', tabId: 'browser', visible: true }), next);
    assert.strictEqual(workspaceReducer(next, { type: 'file/tree-visible', tabId: 'missing', visible: true }), next);
  });

  it('keeps the Git tree independent of Files when selecting or closing a diff', () => {
    const file = fileTab('file', '/repo/a.ts');
    const diffs: WorkspaceTab = {
      id: 'changes', kind: 'diffs', title: 'diffs',
      state: { currentPath: null, mode: 'diff', revision: null, treeVisible: true },
    };
    const collapsed = workspaceReducer({ ...initialState, tabs: [file, diffs] }, {
      type: 'file/tree-visible', tabId: diffs.id, visible: false,
    });
    const selected = workspaceReducer(collapsed, {
      type: 'file/select', tabId: diffs.id,
      selection: { currentPath: '/repo/a.ts', mode: 'diff', revision: 'abc1234' },
    });
    assert.deepEqual(selected.tabs[1].state, {
      currentPath: '/repo/a.ts', mode: 'diff', revision: 'abc1234', treeVisible: false,
    });
    const closed = workspaceReducer(selected, {
      type: 'file/select', tabId: diffs.id,
      selection: { currentPath: null, mode: 'file', revision: null },
    });
    assert.strictEqual(closed.tabs[0], file);
    assert.deepEqual(closed.tabs[1].state, { ...diffs.state, treeVisible: false });
  });

  it('enforces layout minimums and retains wide tree preferences', () => {
    let state = workspaceReducer(initialState, { type: 'layout/width', width: 100 });
    assert.equal(state.width, 320);
    state = workspaceReducer(state, { type: 'layout/width', width: 900 });
    assert.equal(state.width, 900);

    state = workspaceReducer(state, { type: 'layout/file-tree-width', width: 100 });
    assert.equal(state.fileTreeWidth, 160);
    state = workspaceReducer(state, { type: 'layout/file-tree-width', width: 500 });
    assert.equal(state.fileTreeWidth, 500);
    state = workspaceReducer(state, { type: 'layout/file-tree-width', width: 280 });
    assert.equal(state.fileTreeWidth, 280);
  });
});
