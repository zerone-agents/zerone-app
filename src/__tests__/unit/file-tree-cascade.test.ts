import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { FileTreeNode } from '../../types/index.js';
import { findNode, mergeChildren, loadExpandedCascade } from '../../components/project/FileTree.js';

// ── Tests ──────────────────────────────────────────────────────────

describe('loadExpandedCascade', () => {
  it('cascades loading for depth 3+ directories', async () => {
    const tree: FileTreeNode[] = [
      {
        name: 'src',
        path: '/root/src',
        type: 'directory',
        loaded: true,
        children: [
          {
            name: 'components',
            path: '/root/src/components',
            type: 'directory',
            loaded: false,
            children: [],
          },
        ],
      },
    ];

    const expandedDirs = new Set([
      '/root/src',
      '/root/src/components',
      '/root/src/components/ui',
    ]);

    const loadDir = async (dirPath: string): Promise<FileTreeNode[]> => {
      if (dirPath === '/root/src/components') {
        return [
          {
            name: 'ui',
            path: '/root/src/components/ui',
            type: 'directory',
            loaded: false,
            children: [],
          },
        ];
      }
      if (dirPath === '/root/src/components/ui') {
        return [
          {
            name: 'Button.tsx',
            path: '/root/src/components/ui/Button.tsx',
            type: 'file',
          },
        ];
      }
      return [];
    };

    const result = await loadExpandedCascade(tree, expandedDirs, loadDir, () => {});
    const ui = findNode(result, '/root/src/components/ui');
    assert.ok(ui, 'ui node should exist');
    assert.equal(ui.loaded, true, 'ui should be loaded');
    assert.ok(ui.children, 'ui should have children');
    assert.equal(ui.children!.length, 1);
    assert.equal(ui.children![0].name, 'Button.tsx');
  });

  it('handles paths not yet in tree by skipping until parent loads', async () => {
    const tree: FileTreeNode[] = [
      {
        name: 'src',
        path: '/root/src',
        type: 'directory',
        loaded: false,
        children: [],
      },
    ];

    const expandedDirs = new Set(['/root/src', '/root/src/lib']);

    const loadDir = async (dirPath: string): Promise<FileTreeNode[]> => {
      if (dirPath === '/root/src') {
        return [
          {
            name: 'lib',
            path: '/root/src/lib',
            type: 'directory',
            loaded: false,
            children: [],
          },
        ];
      }
      if (dirPath === '/root/src/lib') {
        return [
          {
            name: 'utils.ts',
            path: '/root/src/lib/utils.ts',
            type: 'file',
          },
        ];
      }
      return [];
    };

    const result = await loadExpandedCascade(tree, expandedDirs, loadDir, () => {});
    const lib = findNode(result, '/root/src/lib');
    assert.ok(lib, 'lib node should exist');
    assert.equal(lib.loaded, true, 'lib should be loaded');
    assert.ok(lib.children, 'lib should have children');
    assert.equal(lib.children!.length, 1);
    assert.equal(lib.children![0].name, 'utils.ts');
  });

  it('respects max iterations safety limit', async () => {
    let callCount = 0;
    const expandedDirs = new Set(['/root/loop']);

    const initialTree: FileTreeNode[] = [
      { name: 'loop', path: '/root/loop', type: 'directory', loaded: false, children: [] },
    ];

    const loadDir = async (): Promise<FileTreeNode[]> => {
      callCount++;
      return [
        { name: `child-${callCount}`, path: `/root/loop/child-${callCount}`, type: 'directory', loaded: false, children: [] },
      ];
    };

    const result = await loadExpandedCascade(initialTree, expandedDirs, loadDir, () => {});
    assert.ok(callCount <= 20, `should stop at max iterations, got ${callCount}`);
    assert.ok(callCount >= 1, 'should have loaded at least once');
  });
});
