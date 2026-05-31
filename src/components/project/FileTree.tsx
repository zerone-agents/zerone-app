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
import { useDirectoryWatcher } from "@/hooks/useDirectoryWatcher";
import type { ReactNode } from "react";

interface FileTreeProps {
  workingDirectory: string;
  workspaceDirectory?: string;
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

const dirLabel = (p: string) => p.replace(/\\/g, '/').split('/').pop() || p;

// ── Directory Group Header ──

interface DirectoryGroupHeaderProps {
  directory: string;
  label: string;
  isExpanded: boolean;
  onToggle: () => void;
}

function DirectoryGroupHeader({ directory, label, isExpanded, onToggle }: DirectoryGroupHeaderProps) {
  const { t } = useTranslation();

  return (
    <div>
      <Button
        variant="ghost"
        onClick={onToggle}
        className="flex items-center gap-2 w-full px-2 py-1.5 mb-0.25 has-[>svg]:px-2 bg-muted/40 hover:bg-muted/60 rounded-none transition-colors text-left justify-start shrink-0 h-auto"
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
              }).catch(() => { });
            }
          }}
          title={t('fileTree.openFolder')}
        >
          <FolderOpen size={14} className="text-muted-foreground" />
        </span>
        <span className="text-[13px] font-medium truncate flex-1">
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
    </div>
  );
}

// ── Directory Group Content ──

interface DirectoryGroupContentProps {
  directory: string;
  searchQuery: string;
  onFileSelect: (path: string) => void;
  onFileAdd?: (path: string) => void;
  isExpanded: boolean;
}

function DirectoryGroupContent({ directory, searchQuery, onFileSelect, onFileAdd, isExpanded }: DirectoryGroupContentProps) {
  const [tree, setTree] = useState<FileTreeNode[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const storageKey = `yione:expanded-dirs:${directory}`;
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => {
    if (typeof window === 'undefined') return new Set<string>();
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) return new Set(JSON.parse(saved));
      const legacy = localStorage.getItem('yione:expanded-dirs');
      if (legacy) {
        localStorage.removeItem('yione:expanded-dirs');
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
        setTree(newTree);
        await loadExpandedCascade(
          newTree,
          expandedDirsRef.current,
          loadDirectory,
          (t) => setTree(t),
        );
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
    const handler = () => fetchTree();
    window.addEventListener('refresh-file-tree', handler);
    return () => window.removeEventListener('refresh-file-tree', handler);
  }, [fetchTree]);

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

// ── Resize Handle ──

interface ResizeHandleProps {
  containerRef: React.RefObject<HTMLDivElement | null>;
  onRatioChange: (ratio: number) => void;
}

function ResizeHandle({ containerRef, onRatioChange }: ResizeHandleProps) {
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    if (!isDragging) return;

    const handleMouseMove = (e: MouseEvent) => {
      e.preventDefault();
      if (!containerRef.current) return;

      const rect = containerRef.current.getBoundingClientRect();
      const relativeY = e.clientY - rect.top;
      const newRatio = relativeY / rect.height;
      onRatioChange(Math.min(0.8, Math.max(0.2, newRatio)));
    };

    const handleMouseUp = () => {
      setIsDragging(false);
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);

    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging, containerRef, onRatioChange]);

  return (
    <div
      className={`h-1 w-full cursor-row-resize transition-colors ${isDragging ? 'bg-primary/50' : 'hover:bg-primary/30'}`}
      onMouseDown={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      style={{ cursor: 'row-resize' }}
    />
  );
}

// ── Main FileTree Component ──

export function FileTree({ workingDirectory, workspaceDirectory, onFileSelect, onFileAdd }: FileTreeProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const hasWorkspace = !!workspaceDirectory;
  const hasWorkingDir = !!workingDirectory;
  const [workingDirExpanded, setWorkingDirExpanded] = useState(() => {
    if (typeof window === 'undefined') return true;
    try {
      const saved = localStorage.getItem('yione:working-dir-expanded');
      return saved !== null ? saved === 'true' : true;
    } catch { return true; }
  });
  const [workspaceExpanded, setWorkspaceExpanded] = useState(() => {
    if (typeof window === 'undefined') return true;
    try {
      const saved = localStorage.getItem('yione:workspace-expanded');
      if (saved !== null) return saved === 'true';
      return !hasWorkingDir;
    } catch { return !hasWorkingDir; }
  });
  const [splitRatio, setSplitRatio] = useState(() => {
    if (typeof window === 'undefined') return 0.5;
    try {
      const saved = localStorage.getItem('yione:file-tree-split-ratio');
      return saved !== null ? Math.min(0.8, Math.max(0.2, parseFloat(saved))) : 0.5;
    } catch { return 0.5; }
  });
  const containerRef = useRef<HTMLDivElement>(null);
  const { t } = useTranslation();

  const bothExpanded = hasWorkingDir && hasWorkspace && workingDirExpanded && workspaceExpanded;
  const bothCollapsed = !workingDirExpanded && !workspaceExpanded;

  const handleRatioChange = useCallback((ratio: number) => {
    setSplitRatio(ratio);
    try { localStorage.setItem('yione:file-tree-split-ratio', String(ratio)); } catch { /* ignore */ }
  }, []);

  // Calculate flex values based on split ratio
  const topFlex = splitRatio;
  const bottomFlex = 1 - splitRatio;

  return (
    <div className="flex flex-col h-full min-h-0 overflow-hidden">
      {/* Search Bar */}
      <div className="flex items-center gap-1.5 px-2 py-1.5 shrink-0">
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

      {/* Main Content - Split Panel */}
      <div ref={containerRef} className="flex-1 flex flex-col min-h-0 overflow-hidden">
        {!hasWorkingDir && !hasWorkspace ? (
          <p className="py-4 text-center text-xs text-muted-foreground">
            {t('fileTree.selectFolder')}
          </p>
        ) : (
          <>
            {/* Top Panel: Working Directory */}
            {hasWorkingDir && (
              <div
                className={`flex flex-col min-h-0 overflow-hidden ${bothCollapsed ? 'shrink-0' : ''
                  }`}
                style={{
                  flex: bothExpanded ? topFlex : workingDirExpanded ? 1 : undefined
                }}
              >
                <DirectoryGroupHeader
                  directory={workingDirectory}
                  label={dirLabel(workingDirectory)}
                  isExpanded={workingDirExpanded}
                  onToggle={() => {
                    const next = !workingDirExpanded;
                    setWorkingDirExpanded(next);
                    localStorage.setItem('yione:working-dir-expanded', String(next));
                  }}
                />
                {workingDirExpanded && (
                  <DirectoryGroupContent
                    directory={workingDirectory}
                    searchQuery={searchQuery}
                    onFileSelect={onFileSelect}
                    onFileAdd={onFileAdd}
                    isExpanded={true}
                  />
                )}
              </div>
            )}

            {/* Resize Handle - only show when both panels are expanded */}
            {hasWorkingDir && hasWorkspace && workingDirExpanded && workspaceExpanded && (
              <ResizeHandle containerRef={containerRef} onRatioChange={handleRatioChange} />
            )}

            {/* Bottom Panel: Workspace Directory */}
            {hasWorkspace && (
              <div
                className={`flex flex-col min-h-0 overflow-hidden ${!workspaceExpanded ? 'shrink-0' : ''
                  }`}
                style={{
                  flex: bothExpanded ? bottomFlex : workspaceExpanded ? 1 : undefined
                }}
              >
                <DirectoryGroupHeader
                  directory={workspaceDirectory}
                  label={t('fileTree.defaultWorkspace')}
                  isExpanded={workspaceExpanded}
                  onToggle={() => {
                    const next = !workspaceExpanded;
                    setWorkspaceExpanded(next);
                    localStorage.setItem('yione:workspace-expanded', String(next));
                  }}
                />
                {workspaceExpanded && (
                  <DirectoryGroupContent
                    directory={workspaceDirectory}
                    searchQuery={searchQuery}
                    onFileSelect={onFileSelect}
                    onFileAdd={onFileAdd}
                    isExpanded={true}
                  />
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
