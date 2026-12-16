"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { ArrowsClockwise, LinkSimple } from "@/components/ui/icon";

import {
  FileTree as AIFileTree,
  FileTreeFolder,
  FileTreeFile,
} from "@/components/ai-elements/file-tree";
import { useTranslation } from "@/hooks/useTranslation";
import { useDirectoryWatcher } from "@/hooks/useDirectoryWatcher";
import { shouldHandleFileTreeEvent } from "@/lib/file-tree-events";
import { loadExpandedCascade } from "./file-tree-utils";
import type { FileTreeNode } from "@/types";

function containsMatch(node: FileTreeNode, query: string): boolean {
  const q = query.toLowerCase();
  if (node.name.toLowerCase().includes(q)) return true;
  if (node.children) {
    return node.children.some((child) => containsMatch(child, q));
  }
  return false;
}

function filterTree(nodes: FileTreeNode[], query: string): FileTreeNode[] {
  if (!query) return nodes;
  return nodes
    .filter((node) => containsMatch(node, query))
    .map((node) => ({
      ...node,
      children: node.children ? filterTree(node.children, query) : undefined,
    }));
}

function RenderTreeNodes({ nodes, searchQuery }: { nodes: FileTreeNode[]; searchQuery: string }) {
  const filtered = searchQuery ? filterTree(nodes, searchQuery) : nodes;

  return (
    <>
      {filtered.map((node) => {
        if (node.type === "directory") {
          return (
            <FileTreeFolder
              key={node.path}
              path={node.path}
              name={node.name}
              icon={node.isSymlink ? <LinkSimple size={16} className="text-foreground/60" weight="duotone" /> : undefined}
            >
              {node.children && node.children.length > 0 && (
                <RenderTreeNodes nodes={node.children} searchQuery={searchQuery} />
              )}
            </FileTreeFolder>
          );
        }
        return (
          <FileTreeFile
            key={node.path}
            path={node.path}
            name={node.name}
          />
        );
      })}
    </>
  );
}

interface DirectoryGroupContentProps {
  instanceId: string;
  directory: string;
  searchQuery: string;
  onFileSelect: (path: string) => void;
  onFileAdd?: (path: string) => void;
  isExpanded: boolean;
}

export function DirectoryGroupContent({ instanceId, directory, searchQuery, onFileSelect, onFileAdd, isExpanded }: DirectoryGroupContentProps) {
  const [tree, setTree] = useState<FileTreeNode[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const storageKey = `zerone:expanded-dirs:${directory}`;
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => {
    if (typeof window === 'undefined') return new Set<string>();
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) return new Set(JSON.parse(saved));
      const legacy = localStorage.getItem('zerone:expanded-dirs');
      if (legacy) {
        localStorage.removeItem('zerone:expanded-dirs');
        return new Set(JSON.parse(legacy));
      }
    } catch {
      // ignore
    }
    return new Set<string>();
  });
  const abortRef = useRef<AbortController | null>(null);
  const expandedDirsRef = useRef(expandedDirs);
  expandedDirsRef.current = expandedDirs;
  const { t } = useTranslation();

  const loadDirectory = useCallback(async (dirPath: string): Promise<FileTreeNode[]> => {
    try {
      const res = await fetch(
        `/api/files?dir=${encodeURIComponent(dirPath)}&baseDir=${encodeURIComponent(directory)}&depth=1&_t=${Date.now()}`
      );
      if (res.ok) {
        const data = await res.json();
        return data.tree || [];
      }
    } catch {
      // Folder stays collapsed on failure
    }
    return [];
  }, [directory]);

  const fetchTree = useCallback(async () => {
    if (abortRef.current) {
      abortRef.current.abort();
    }

    if (!directory) {
      abortRef.current = null;
      setTree([]);
      setError(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/files?dir=${encodeURIComponent(directory)}&baseDir=${encodeURIComponent(directory)}&depth=4&_t=${Date.now()}`,
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      if (res.ok) {
        const data = await res.json();
        if (controller.signal.aborted) return;
        const newTree: FileTreeNode[] = data.tree || [];
        const expandedTree = await loadExpandedCascade(
          newTree,
          expandedDirsRef.current,
          loadDirectory,
          () => {},
        );
        if (!controller.signal.aborted) setTree(expandedTree);
      } else {
        const errData = await res.json().catch(() => ({ error: res.statusText }));
        setTree([]);
        setError(errData.error || `Failed to load (${res.status})`);
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      setTree([]);
      setError('Failed to load file tree');
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [directory, loadDirectory]);

  const handleExpandedChange = useCallback(
    (newExpanded: Set<string>) => {
      setExpandedDirs(newExpanded);
      localStorage.setItem(storageKey, JSON.stringify(Array.from(newExpanded)));
      loadExpandedCascade(
        tree,
        newExpanded,
        loadDirectory,
        (t) => setTree(t),
      );
    },
    [tree, loadDirectory, storageKey]
  );

  useEffect(() => {
    fetchTree();
  }, [fetchTree]);

  useEffect(() => {
    return () => {
      if (abortRef.current) {
        abortRef.current.abort();
      }
    };
  }, []);

  useEffect(() => {
    const globalRefreshHandler = (event: Event) => {
      if (!(event as CustomEvent).detail && shouldHandleFileTreeEvent(event, instanceId, 'all')) fetchTree();
    };
    const instanceRefreshHandler = (event: Event) => {
      if (shouldHandleFileTreeEvent(event, instanceId, 'instance')) fetchTree();
    };
    const collapseHandler = (event: Event) => {
      if (shouldHandleFileTreeEvent(event, instanceId, 'instance')) setExpandedDirs(new Set());
    };
    window.addEventListener('refresh-file-tree', globalRefreshHandler);
    window.addEventListener('refresh-file-tree', instanceRefreshHandler);
    window.addEventListener('collapse-file-tree', collapseHandler);
    return () => {
      window.removeEventListener('refresh-file-tree', globalRefreshHandler);
      window.removeEventListener('refresh-file-tree', instanceRefreshHandler);
      window.removeEventListener('collapse-file-tree', collapseHandler);
    };
  }, [fetchTree, instanceId]);

  useDirectoryWatcher({
    directory,
    onChange: fetchTree,
    enabled: isExpanded,
  });

  if (!isExpanded) return null;

  return (
    <div className="flex-1 min-h-0 min-w-0 overflow-auto">
      {loading && tree.length === 0 ? (
        <div className="flex items-center justify-center py-4">
          <ArrowsClockwise size={14} className="animate-spin text-muted-foreground" />
        </div>
      ) : tree.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12">
          <svg className="w-12 h-12 text-muted-foreground/20 mb-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 12.75V12A2.25 2.25 0 014.5 9.75h15A2.25 2.25 0 0121.75 12v.75m-8.69-6.44l-2.12-2.12a1.5 1.5 0 00-1.061-.44H4.5A2.25 2.25 0 002.25 6v12a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18V9a2.25 2.25 0 00-2.25-2.25h-5.379a1.5 1.5 0 01-1.06-.44z" />
          </svg>
          <p className="text-sm text-muted-foreground/60">
            {error ? error : directory ? t('fileTree.noFiles') : t('fileTree.selectFolder')}
          </p>
        </div>
      ) : (
        <AIFileTree
          expanded={expandedDirs}
          defaultExpanded={expandedDirs}
          onExpandedChange={handleExpandedChange}
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- AI Elements FileTree onSelect type conflicts with HTMLAttributes.onSelect
          onSelect={onFileSelect as any}
          onAdd={onFileAdd}
          className="border-0 rounded-none"
        >
          <RenderTreeNodes nodes={tree} searchQuery={searchQuery} />
        </AIFileTree>
      )}
    </div>
  );
}
