"use client";

import { useState, useCallback, useEffect, useRef } from "react";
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
  workspaceDirectory?: string;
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

interface DirectoryGroupProps {
  directory: string;
  label: string;
  searchQuery: string;
  onFileSelect: (path: string) => void;
  onFileAdd?: (path: string) => void;
  onExpandChange?: (expanded: boolean) => void;
}

function DirectoryGroup({ directory, label, searchQuery, onFileSelect, onFileAdd, onExpandChange }: DirectoryGroupProps) {
  const [tree, setTree] = useState<FileTreeNode[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isExpanded, setIsExpanded] = useState(true);
  const abortRef = useRef<AbortController | null>(null);
  const { t } = useTranslation();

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
  }, [directory]);

  const loadDirectory = useCallback(async (dirPath: string) => {
    try {
      const res = await fetch(
        `/api/files?dir=${encodeURIComponent(dirPath)}&baseDir=${encodeURIComponent(directory)}&depth=1&_t=${Date.now()}`
      );
      if (res.ok) {
        const data = await res.json();
        const children: FileTreeNode[] = data.tree || [];
        setTree((prev) => mergeChildren(prev, dirPath, children));
      }
    } catch {
      // Folder stays collapsed on failure
    }
  }, [directory]);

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

  const toggleExpand = () => {
    const newExpanded = !isExpanded;
    setIsExpanded(newExpanded);
    onExpandChange?.(newExpanded);
  };

  return (
    <div className="border-b border-border/40 last:border-b-0">
      {/* Directory Group Header */}
      <Button
        variant="ghost"
        onClick={toggleExpand}
        className="flex items-center gap-2 w-full px-3 py-2 hover:bg-accent/50 transition-colors text-left justify-start"
      >
        <span
          className="shrink-0 cursor-pointer hover:text-foreground transition-colors"
          onClick={(e) => {
            e.stopPropagation();
            if (window.electronAPI?.shell?.openPath) {
              window.electronAPI.shell.openPath(directory);
            } else {
              fetch('/api/files/open', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ path: directory }),
              }).catch(() => {});
            }
          }}
          title={t('fileTree.openFolder')}
        >
          <FolderOpen size={14} className="text-muted-foreground" />
        </span>
        <span className="text-[12px] font-medium truncate flex-1">
          {label}
        </span>
        <svg
          className={`w-3 h-3 text-muted-foreground transition-transform ${isExpanded ? 'rotate-90' : ''}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
      </Button>

      {/* Directory Content */}
      {isExpanded && (
        <div className="px-2 pb-2">
          {loading && tree.length === 0 ? (
            <div className="flex items-center justify-center py-4">
              <ArrowsClockwise size={14} className="animate-spin text-muted-foreground" />
            </div>
          ) : tree.length === 0 ? (
            <p className="py-2 text-center text-xs text-muted-foreground">
              {error ? error : directory ? t('fileTree.noFiles') : t('fileTree.selectFolder')}
            </p>
          ) : (
            <AIFileTree
              defaultExpanded={new Set<string>()}
              onExpandedChange={handleExpandedChange}
              // eslint-disable-next-line @typescript-eslint/no-explicit-any -- AI Elements FileTree onSelect type conflicts with HTMLAttributes.onSelect
              onSelect={onFileSelect as any}
              onAdd={onFileAdd}
              className="border-0 rounded-none"
            >
              {/* Skip root directory, render children directly */}
              {tree.length === 1 && tree[0].type === 'directory' ? (
                <RenderTreeNodes nodes={tree[0].children || []} searchQuery={searchQuery} />
              ) : (
                <RenderTreeNodes nodes={tree} searchQuery={searchQuery} />
              )}
            </AIFileTree>
          )}
        </div>
      )}
    </div>
  );
}

export function FileTree({ workingDirectory, workspaceDirectory, extraDirectories, onFileSelect, onFileAdd }: FileTreeProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [workspaceExpanded, setWorkspaceExpanded] = useState(true);
  const { t } = useTranslation();

  const hasWorkspace = !!workspaceDirectory;
  const hasWorkingDir = !!workingDirectory;

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Search Bar */}
      <div className="flex items-center gap-1.5 px-4 py-2 shrink-0 border-b border-border/40">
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
      </div>

      {/* Directory Groups */}
      <div className="flex-1 overflow-auto flex flex-col">
        {!hasWorkingDir && !hasWorkspace ? (
          <p className="py-4 text-center text-xs text-muted-foreground">
            {t('fileTree.selectFolder')}
          </p>
        ) : (
          <>
            {/* User-bound working directory */}
            {hasWorkingDir && (
              <DirectoryGroup
                directory={workingDirectory}
                label={`${dirLabel(workingDirectory)} ${t('fileTree.currentWorkspace')}`}
                searchQuery={searchQuery}
                onFileSelect={onFileSelect}
                onFileAdd={onFileAdd}
              />
            )}
            
            {/* Extra directories */}
            {(extraDirectories || []).map((dir) => (
              <DirectoryGroup
                key={dir}
                directory={dir}
                label={dirLabel(dir)}
                searchQuery={searchQuery}
                onFileSelect={onFileSelect}
                onFileAdd={onFileAdd}
              />
            ))}
            
            {/* Workspace directory (auto-created) - 收起时移到底部，展开时居中 */}
            {hasWorkspace && (
              <div className={workspaceExpanded ? 'flex-1 flex flex-col justify-center' : 'mt-auto'}>
                <DirectoryGroup
                  directory={workspaceDirectory}
                  label={`Workspace ${t('fileTree.defaultWorkspace')}`}
                  searchQuery={searchQuery}
                  onFileSelect={onFileSelect}
                  onFileAdd={onFileAdd}
                  onExpandChange={setWorkspaceExpanded}
                />
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
