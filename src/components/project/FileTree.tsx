"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { ArrowsClockwise, MagnifyingGlass, FileCode, Code, File, FolderOpen } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { FileTreeNode } from "@/types";
import {
  FileTree as AIFileTree,
  FileTreeFolder,
  FileTreeFile,
} from "@/components/ai-elements/file-tree";
import { useTranslation } from "@/hooks/useTranslation";
import type { ReactNode } from "react";

interface FileTreeProps {
  workingDirectory: string;
  extraDirectories?: string[];
  onFileSelect: (path: string) => void;
  onFileAdd?: (path: string) => void;
}

function getFileIcon(extension?: string): ReactNode {
  switch (extension) {
    case "ts":
    case "tsx":
    case "js":
    case "jsx":
    case "py":
    case "rb":
    case "rs":
    case "go":
    case "java":
    case "c":
    case "cpp":
    case "h":
    case "hpp":
    case "cs":
    case "swift":
    case "kt":
    case "dart":
    case "lua":
    case "php":
    case "zig":
      return <FileCode size={16} className="text-muted-foreground" />;
    case "json":
    case "yaml":
    case "yml":
    case "toml":
      return <Code size={16} className="text-muted-foreground" />;
    case "md":
    case "mdx":
    case "txt":
    case "csv":
      return <File size={16} className="text-muted-foreground" />;
    default:
      return <File size={16} className="text-muted-foreground" />;
  }
}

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

function mergeChildren(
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

function findNode(nodes: FileTreeNode[], targetPath: string): FileTreeNode | undefined {
  for (const node of nodes) {
    if (node.path === targetPath) return node;
    if (node.children) {
      const found = findNode(node.children, targetPath);
      if (found) return found;
    }
  }
  return undefined;
}

function RenderTreeNodes({ nodes, searchQuery }: { nodes: FileTreeNode[]; searchQuery: string }) {
  const filtered = searchQuery ? filterTree(nodes, searchQuery) : nodes;

  return (
    <>
      {filtered.map((node) => {
        if (node.type === "directory") {
          return (
            <FileTreeFolder key={node.path} path={node.path} name={node.name}>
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
            icon={getFileIcon(node.extension)}
          />
        );
      })}
    </>
  );
}

function dirLabel(p: string) {
  const parts = p.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || p;
}

function SingleRootTree({
  workingDirectory,
  label,
  onFileSelect,
  onFileAdd,
  searchQuery,
}: {
  workingDirectory: string;
  label?: string;
  onFileSelect: (path: string) => void;
  onFileAdd?: (path: string) => void;
  searchQuery: string;
}) {
  const [tree, setTree] = useState<FileTreeNode[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const { t } = useTranslation();

  const fetchTree = useCallback(async () => {
    if (abortRef.current) {
      abortRef.current.abort();
    }

    if (!workingDirectory) {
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
        `/api/files?dir=${encodeURIComponent(workingDirectory)}&baseDir=${encodeURIComponent(workingDirectory)}&depth=1&_t=${Date.now()}`,
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      if (res.ok) {
        const data = await res.json();
        if (controller.signal.aborted) return;
        setTree(data.tree || []);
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
  }, [workingDirectory]);

  const loadDirectory = useCallback(async (dirPath: string) => {
    try {
      const res = await fetch(
        `/api/files?dir=${encodeURIComponent(dirPath)}&baseDir=${encodeURIComponent(workingDirectory)}&depth=1&_t=${Date.now()}`
      );
      if (res.ok) {
        const data = await res.json();
        const children: FileTreeNode[] = data.tree || [];
        setTree((prev) => mergeChildren(prev, dirPath, children));
      }
    } catch {
      // Folder stays collapsed on failure
    }
  }, [workingDirectory]);

  const handleExpandedChange = useCallback(
    (newExpanded: Set<string>) => {
      for (const p of newExpanded) {
        const node = findNode(tree, p);
        if (node && node.type === 'directory' && !node.loaded) {
          loadDirectory(p);
        }
      }
    },
    [tree, loadDirectory]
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
    const handler = () => fetchTree();
    window.addEventListener('refresh-file-tree', handler);
    return () => window.removeEventListener('refresh-file-tree', handler);
  }, [fetchTree]);

  if (loading && tree.length === 0) {
    return (
      <div className="flex items-center justify-center py-4">
        <ArrowsClockwise size={14} className="animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (tree.length === 0) {
    return (
      <p className="py-2 text-center text-xs text-muted-foreground">
        {error ? error : workingDirectory ? t('fileTree.noFiles') : t('fileTree.selectFolder')}
      </p>
    );
  }

  return (
    <>
      {label && (
        <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/60">
          {label}
        </div>
      )}
      <AIFileTree
        defaultExpanded={new Set()}
        onExpandedChange={handleExpandedChange}
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- AI Elements FileTree onSelect type conflicts with HTMLAttributes.onSelect
        onSelect={onFileSelect as any}
        onAdd={onFileAdd}
        className="border-0 rounded-none"
      >
        <RenderTreeNodes nodes={tree} searchQuery={searchQuery} />
      </AIFileTree>
    </>
  );
}

export function FileTree({ workingDirectory, extraDirectories, onFileSelect, onFileAdd }: FileTreeProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const { t } = useTranslation();

  const handleOpenFolder = () => {
    if (!workingDirectory) return;
    if (window.electronAPI?.shell?.openPath) {
      window.electronAPI.shell.openPath(workingDirectory);
    } else {
      fetch("/api/files/open", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: workingDirectory }),
      }).catch(() => {});
    }
  };

  const allDirs = [workingDirectory, ...(extraDirectories || [])].filter(Boolean);
  const hasExtra = (extraDirectories || []).length > 0;

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center gap-1.5 px-4 py-2 shrink-0">
        <div className="relative flex-1 min-w-0">
          <MagnifyingGlass size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
          <Input
            placeholder={t('fileTree.filterFiles')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="h-7 pl-7 text-xs"
          />
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => window.dispatchEvent(new Event('refresh-file-tree'))}
          className="h-7 w-7 shrink-0"
        >
          <ArrowsClockwise size={12} />
          <span className="sr-only">{t('fileTree.refresh')}</span>
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={handleOpenFolder}
          disabled={!workingDirectory}
          className="h-7 w-7 shrink-0"
        >
          <FolderOpen size={12} />
          <span className="sr-only">{t('fileTree.openFolder')}</span>
        </Button>
      </div>

      <div className="flex-1 overflow-auto">
        {allDirs.length === 0 ? (
          <p className="py-4 text-center text-xs text-muted-foreground">
            {t('fileTree.selectFolder')}
          </p>
        ) : (
          <>
            <SingleRootTree
              key={workingDirectory}
              workingDirectory={workingDirectory}
              label={hasExtra ? dirLabel(workingDirectory) : undefined}
              onFileSelect={onFileSelect}
              onFileAdd={onFileAdd}
              searchQuery={searchQuery}
            />
            {(extraDirectories || []).map((dir) => (
              <div key={dir}>
                <div className="mx-3 my-1 border-t border-border/40" />
                <SingleRootTree
                  workingDirectory={dir}
                  label={dirLabel(dir)}
                  onFileSelect={onFileSelect}
                  onFileAdd={onFileAdd}
                  searchQuery={searchQuery}
                />
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
