import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  fileTabTitle,
  nextNumberedTabTitle,
  normalizeWorkspacePath,
} from '../../lib/workspace/path';
import { workspaceTabLabel } from '../../lib/workspace/tab-registry';
import type { WorkspaceTab } from '../../lib/workspace/types';

function fileTab(currentPath: string | null, mode: 'file' | 'diff' = 'file'): WorkspaceTab {
  return {
    id: currentPath ?? 'file',
    kind: 'file',
    title: currentPath ? currentPath.split('/').pop() || 'file' : 'file',
    state: { currentPath, mode, revision: null, treeVisible: true },
  };
}

describe('workspace path helpers', () => {
  it('normalizes separators and derives locale-neutral file titles', () => {
    assert.equal(normalizeWorkspacePath('C:\\repo\\\\nested//a.ts'), 'C:/repo/nested/a.ts');
    assert.equal(fileTabTitle('C:\\repo\\nested\\a.ts'), 'a.ts');
    assert.equal(fileTabTitle('/repo/b.md'), 'b.md');
    assert.equal(fileTabTitle(null), 'file');
    assert.equal(fileTabTitle(''), 'file');
    assert.equal(fileTabTitle('/repo/folder/'), '/repo/folder/');
  });

  it('numbers browser and terminal Tabs independently and ignores malformed titles', () => {
    const tabs = [
      { kind: 'browser', title: 'browser:1' },
      { kind: 'terminal', title: 'terminal:4' },
      { kind: 'browser', title: 'browser:3' },
      { kind: 'browser', title: 'browser:invalid' },
      { kind: 'browser', title: 'browser:2.5' },
      { kind: 'file', title: 'browser:8' },
    ];
    assert.equal(nextNumberedTabTitle(tabs, 'browser'), 'browser:4');
    assert.equal(nextNumberedTabTitle(tabs, 'terminal'), 'terminal:5');
    assert.equal(nextNumberedTabTitle([], 'browser'), 'browser:1');
  });

  it('reuses a deleted trailing number because numbering derives from current tabs', () => {
    assert.equal(nextNumberedTabTitle([
      { kind: 'browser', title: 'browser:1' },
      { kind: 'browser', title: 'browser:3' },
    ], 'browser'), 'browser:4');
    assert.equal(nextNumberedTabTitle([
      { kind: 'browser', title: 'browser:1' },
    ], 'browser'), 'browser:2');
  });

  it('localizes labels without changing the stored titles', () => {
    const labels = {
      file: '文件',
      diffs: '改动',
      memory: '记忆',
      browser: (number: number) => `浏览器 ${number}`,
      terminal: (number: number) => `终端 ${number}`,
      diff: (name: string) => `${name} 的差异`,
    };
    assert.equal(workspaceTabLabel(fileTab(null), labels), '文件');
    assert.equal(workspaceTabLabel(fileTab('/repo/a.ts'), labels), 'a.ts');
    assert.equal(workspaceTabLabel(fileTab('/repo/a.ts', 'diff'), labels), 'a.ts 的差异');
    assert.equal(workspaceTabLabel(fileTab('/repo/.zerone/memories/.workspaces/abc.md'), labels), '记忆');
    assert.equal(workspaceTabLabel(fileTab('/tmp/custom-memories/.workspaces/abc.md'), labels), '记忆');
    assert.equal(workspaceTabLabel({ id: 'browser', kind: 'browser', title: 'browser:2', state: {} }, labels), '浏览器 2');
    assert.equal(workspaceTabLabel({ id: 'terminal', kind: 'terminal', title: 'terminal:3', state: {} }, labels), '终端 3');
    assert.equal(workspaceTabLabel({ id: 'terminal', kind: 'terminal', title: 'custom', state: {} }, labels), 'custom');
    assert.equal(workspaceTabLabel({ id: 'browser', kind: 'browser', title: 'terminal:3', state: {} }, labels), 'terminal:3');
  });

  it('rejects unknown Tab kinds instead of treating them as terminal', () => {
    const labels = {
      file: '文件',
      diffs: '改动',
      memory: '记忆',
      browser: (number: number) => `浏览器 ${number}`,
      terminal: (number: number) => `终端 ${number}`,
      diff: (name: string) => `${name} 的差异`,
    };
    const unknown = { id: 'unknown', kind: 'unknown', title: 'terminal:1', state: {} } as unknown as WorkspaceTab;
    assert.throws(() => workspaceTabLabel(unknown, labels), /Unsupported workspace tab kind/);
  });
});
