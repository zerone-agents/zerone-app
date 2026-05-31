import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { FileTreeNode } from '../../types/index.js';

const MAX_ITERATIONS = 20;

function findNode(tree: FileTreeNode[], path: string): FileTreeNode | undefined {
  for (const node of tree) {
    if (node.path === path) return node;
    if (node.children) {
      const found = findNode(node.children, path);
      if (found) return found;
    }
  }
  return undefined;
}

function mergeChildren(parent: FileTreeNode, newChildren: FileTreeNode[]): void {
  if (!parent.children) {
    parent.children = newChildren;
    return;
  }
  const existingPaths = new Set(parent.children.map(c => c.path));
  for (const child of newChildren) {
    if (!existingPaths.has(child.path)) {
      parent.children.push(child);
    }
  }
}

async function loadExpandedCascade(
  tree: FileTreeNode[],
  expandedDirs: Set<string>,
  loadDir: (dirPath: string) => Promise<FileTreeNode[]>,
): Promise<FileTreeNode[]> {
  for (let i = 0; i < MAX_ITERATIONS; i++) {
    let loadedAny = false;
    for (const dirPath of expandedDirs) {
      const node = findNode(tree, dirPath);
      if (!node || node.type !== 'directory') continue;
      if (node.loaded) continue;
      const children = await loadDir(dirPath);
      mergeChildren(node, children);
      node.loaded = true;
      loadedAny = true;
    }
    if (!loadedAny) break;
  }
  return tree;
}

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

    const result = await loadExpandedCascade(tree, expandedDirs, loadDir);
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

    const result = await loadExpandedCascade(tree, expandedDirs, loadDir);
    const lib = findNode(result, '/root/src/lib');
    assert.ok(lib, 'lib node should exist');
    assert.equal(lib.loaded, true, 'lib should be loaded');
    assert.ok(lib.children, 'lib should have children');
    assert.equal(lib.children!.length, 1);
    assert.equal(lib.children![0].name, 'utils.ts');
  });

  it('respects max iterations safety limit', async () => {
    const tree: FileTreeNode[] = [
      {
        name: 'loop',
        path: '/loop',
        type: 'directory',
        loaded: false,
        children: [],
      },
    ];

    const expandedDirs = new Set(['/loop']);
    let callCount = 0;

    const loadDir = async (_dirPath: string): Promise<FileTreeNode[]> => {
      callCount++;
      return [
        {
          name: 'loop',
          path: '/loop',
          type: 'directory',
          loaded: false,
          children: [],
        },
      ];
    };

    await loadExpandedCascade(tree, expandedDirs, loadDir);
    assert.ok(
      callCount <= MAX_ITERATIONS,
      `loadDir should be called at most ${MAX_ITERATIONS} times, got ${callCount}`,
    );
  });
});
