import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createWorkspaceTab,
  getWorkspaceTabHandler,
  isWorkspaceTabKind,
  parseWorkspaceTab,
  serializeWorkspaceTab,
  workspaceTabHandlers,
  workspaceTabLabel,
  type WorkspaceTabLabels,
} from '../../lib/workspace/tab-registry';
import type { WorkspaceTabKind } from '../../lib/workspace/types';

const labels: WorkspaceTabLabels = {
  file: 'File',
  diffs: 'diffs',
  memory: 'Memory',
  diff: name => `${name} diff`,
  browser: number => `Browser ${number}`,
  terminal: number => `Terminal ${number}`,
};

describe('workspace Tab kind registry', () => {
  it('owns every supported kind and rejects unknown runtime values', () => {
    const kinds: WorkspaceTabKind[] = ['file', 'diffs', 'browser', 'terminal'];
    assert.deepEqual(Object.keys(workspaceTabHandlers).sort(), [...kinds].sort());
    for (const kind of kinds) assert.equal(isWorkspaceTabKind(kind), true);
    assert.equal(isWorkspaceTabKind('unknown'), false);
    assert.throws(() => getWorkspaceTabHandler('unknown' as WorkspaceTabKind), /Unsupported workspace tab kind/);
  });

  it('uses the live page title while discarding browser state in both snapshot directions', () => {
    const browser = createWorkspaceTab('browser', { id: 'web', tabs: [] }, { url: 'https://example.org/' });
    browser.state.pageTitle = 'Example';
    assert.equal(workspaceTabLabel(browser, labels), 'Example');
    const saved = { id: 'web', kind: 'browser', title: 'browser:1', state: {} };
    assert.deepEqual(serializeWorkspaceTab(browser), saved);
    assert.deepEqual(parseWorkspaceTab(browser), saved);
  });

  it('creates, parses, serializes, and labels each kind through the registry', () => {
    const file = createWorkspaceTab('file', { id: 'file', tabs: [] }, {
      file: { currentPath: '/repo/a.ts', mode: 'diff', revision: 'r1', treeVisible: false },
    });
    const diffs = createWorkspaceTab('diffs', { id: 'changes', tabs: [] });
    const browser = createWorkspaceTab('browser', { id: 'browser', tabs: [] });
    const terminal = createWorkspaceTab('terminal', { id: 'terminal', tabs: [] });

    assert.equal(file.title, 'a.ts');
    assert.equal(browser.title, 'browser:1');
    assert.equal(terminal.title, 'terminal:1');
    assert.equal(workspaceTabLabel(file, labels), 'a.ts diff');
    assert.equal(workspaceTabLabel(diffs, labels), 'diffs');
    assert.equal(workspaceTabLabel(diffs, { ...labels, diffs: '改动' }), '改动');
    assert.equal(workspaceTabLabel(browser, labels), 'Browser 1');
    assert.equal(workspaceTabLabel(terminal, labels), 'Terminal 1');

    for (const tab of [file, diffs, browser, terminal]) {
      assert.deepEqual(parseWorkspaceTab(tab), tab);
      assert.deepEqual(serializeWorkspaceTab(tab), tab);
    }
  });

  it('restores the Git tree from new and previous diffs snapshots', () => {
    const tab = createWorkspaceTab('diffs', { id: 'changes', tabs: [] });
    assert.equal(tab.state.treeVisible, true);
    const old = { ...tab, state: { currentPath: null, mode: 'diff', revision: null } };
    assert.deepEqual(parseWorkspaceTab(old), tab);
    assert.equal(parseWorkspaceTab({ ...tab, state: { ...tab.state, treeVisible: 'yes' } }), undefined);
    tab.state.treeVisible = false;
    assert.deepEqual(parseWorkspaceTab(serializeWorkspaceTab(tab)), tab);
  });

  it('rejects unknown snapshot kinds and strips runtime fields before serialization', () => {
    assert.equal(parseWorkspaceTab({ id: 'x', kind: 'unknown', title: 'x', state: {} }), undefined);
    const terminal = {
      id: 'terminal',
      kind: 'terminal',
      title: 'terminal:1',
      state: { terminalId: 'runtime-only' },
      runtimeOnly: true,
    } as unknown as ReturnType<typeof createWorkspaceTab<'terminal'>>;
    assert.deepEqual(serializeWorkspaceTab(terminal), {
      id: 'terminal',
      kind: 'terminal',
      title: 'terminal:1',
      state: {},
    });
  });
});
