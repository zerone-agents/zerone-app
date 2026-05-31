import type { FileTreeNode } from "@/types";

export function mergeChildren(
  nodes: FileTreeNode[],
  dirPath: string,
  children: FileTreeNode[],
): FileTreeNode[] {
  return nodes.map((node) => {
    if (node.path === dirPath) {
      return { ...node, children, loaded: true };
    }
    if (node.children) {
      return {
        ...node,
        children: mergeChildren(node.children, dirPath, children),
      };
    }
    return node;
  });
}

export function findNode(nodes: FileTreeNode[], targetPath: string): FileTreeNode | undefined {
  for (const node of nodes) {
    if (node.path === targetPath) return node;
    if (node.children) {
      const found = findNode(node.children, targetPath);
      if (found) return found;
    }
  }
  return undefined;
}

export async function loadExpandedCascade(
  currentTree: FileTreeNode[],
  expandedDirs: Set<string>,
  loadDir: (dirPath: string) => Promise<FileTreeNode[]>,
  onTreeUpdate: (tree: FileTreeNode[]) => void,
): Promise<FileTreeNode[]> {
  let tree = currentTree;
  let changed = true;
  let iterations = 0;
  const MAX_ITERATIONS = 20;

  while (changed && iterations < MAX_ITERATIONS) {
    changed = false;
    iterations++;
    for (const p of expandedDirs) {
      const node = findNode(tree, p);
      if (node && node.type === 'directory' && !node.loaded) {
        const children = await loadDir(p);
        tree = mergeChildren(tree, p, children);
        onTreeUpdate(tree);
        changed = true;
      }
    }
  }
  return tree;
}
