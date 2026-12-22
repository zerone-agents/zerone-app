'use client';

import { useMemo, useState, useRef } from 'react';
import path from 'path';
import { CaretRight, GitBranch } from '@/components/ui/icon';
import { FileTree, FileTreeFile, FileTreeFolder, FileTreeName } from '@/components/ai-elements/file-tree';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';
import { getGitPanelCache, updateGitPanelCache } from '@/lib/git-panel-cache';
import { createDirectoryRequestGuard } from '@/lib/session-directory';
import { relativeLocalPath } from '@/lib/open-local-path';
import type { FileSelection } from '@/lib/workspace/types';
import type { GitChangedFile, GitCommit, GitCommitFilesResponse, GitStatusResponse } from '@/types';

export interface SessionGitPanelProps {
  directory: string;
  status: GitStatusResponse;
  selection: FileSelection | null;
  onOpenFile: (path: string, mode: 'diff', revision?: string | null) => void;
}

export function SessionGitPanel({ directory, status, selection, onOpenFile }: SessionGitPanelProps) {
  const { t } = useTranslation();
  const requestGuardRef = useRef(createDirectoryRequestGuard(directory));
  requestGuardRef.current.update(directory);
  const initialCache = getGitPanelCache(directory);
  const selectedPath = selection?.currentPath && relativeLocalPath(selection.currentPath, directory);
  const [expandedCommit, setExpandedCommit] = useState(() => {
    const hash = initialCache.expandedCommit;
    // A previous tab can have closed before its commit files finished loading.
    return hash && initialCache.commitFiles[`${directory}:${hash}`] ? hash : null;
  });
  const [commitFiles, setCommitFiles] = useState<Record<string, GitChangedFile[]>>(initialCache.commitFiles);
  const [commitLoading, setCommitLoading] = useState<string | null>(null);
  const [commitErrors, setCommitErrors] = useState<Record<string, boolean>>(initialCache.commitErrors);

  const handleFileClick = (filePath: string) => {
    if (!directory) return;
    const absPath = path.join(directory, filePath).replace(/\\/g, '/');
    onOpenFile(absPath, 'diff');
  };

  const commitCacheKey = (hash: string) => `${directory}:${hash}`;

  const handleCommitToggle = async (commit: GitCommit) => {
    if (!directory) return;
    const request = requestGuardRef.current.capture();
    const requestDirectory = request.directory;
    if (expandedCommit === commit.hash) {
      setExpandedCommit(null);
      updateGitPanelCache(requestDirectory, { expandedCommit: null });
      return;
    }
    setExpandedCommit(commit.hash);
    updateGitPanelCache(requestDirectory, { expandedCommit: commit.hash });
    const key = commitCacheKey(commit.hash);
    if (commitFiles[key] || commitLoading === key) return;
    setCommitLoading(key);
    setCommitErrors((current) => {
      const next = { ...current, [key]: false };
      updateGitPanelCache(requestDirectory, { commitErrors: next });
      return next;
    });
    try {
      const searchParams = new URLSearchParams({ dir: requestDirectory, hash: commit.hash });
      const response = await fetch(`/api/git/commit-files?${searchParams.toString()}`);
      if (!response.ok) throw new Error('Failed to load commit files');
      const data: GitCommitFilesResponse = await response.json();
      if (!requestGuardRef.current.accepts(request)) return;
      setCommitFiles((current) => {
        const next = { ...current, [key]: data.files };
        updateGitPanelCache(requestDirectory, { commitFiles: next });
        return next;
      });
    } catch {
      if (!requestGuardRef.current.accepts(request)) return;
      setCommitErrors((current) => {
        const next = { ...current, [key]: true };
        updateGitPanelCache(requestDirectory, { commitErrors: next });
        return next;
      });
    } finally {
      setCommitLoading((current) => current === key ? null : current);
    }
  };

  const handleCommitFileClick = (commit: GitCommit, filePath: string) => {
    if (!directory) return;
    const absPath = path.join(directory, filePath).replace(/\\/g, '/');
    onOpenFile(absPath, 'diff', commit.hash);
  };

  const branchLabel = status.detached
    ? t('git.detached')
    : status.branch ?? t('git.detached');

  return (
    <div className="flex h-full min-h-0 flex-col">
      <Tooltip delayDuration={500}>
        <TooltipTrigger asChild>
          <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border/40 px-3 font-mono text-[13px] text-primary/80">
            <GitBranch
              size={13}
              weight="bold"
              className="shrink-0 text-primary/80"
            />
            <span className="flex-1 truncate font-medium text-primary/80">
              {branchLabel}
            </span>
            <span
              className={cn(
                'h-1.5 w-1.5 shrink-0 rounded-full',
                status.dirty ? 'bg-status-warning' : 'bg-status-success'
              )}
              title={status.dirty ? t('git.dirty') : t('git.clean')}
            />
          </div>
        </TooltipTrigger>
        <TooltipContent side="left" className="max-w-sm">
          <div className="max-h-64 overflow-y-auto font-mono text-xs">
            {status.localBranches.map((branch) => (
              <div
                key={branch}
                className={cn(
                  'py-0.5',
                  branch === status.branch && 'font-semibold text-primary',
                )}
              >
                {branch}
              </div>
            ))}
          </div>
        </TooltipContent>
      </Tooltip>
      <div className="min-h-0 overflow-y-auto px-2 py-1">
        {status.changedFiles.length > 0 ? (
          <ChangedFileTree
            files={status.changedFiles}
            selectedPath={selection?.revision ? null : selectedPath}
            onOpen={handleFileClick}
          />
        ) : (
          <p className="px-1 py-3 text-sm text-muted-foreground">{t('git.noChanges')}</p>
        )}
        <div className="my-1.5 mx-1 border-t border-border/40" />
        <div className="flex items-center gap-3 px-1 py-0.5 text-[12px] text-muted-foreground font-mono">
          {status.hasUpstream ? (
            status.ahead === 0 && status.behind === 0 ? (
              <span>{t('git.upToDate')}</span>
            ) : (
              <>
                {status.ahead > 0 && (
                  <span className="text-status-success-foreground">
                    ↑ {t('git.ahead', { count: status.ahead })}
                  </span>
                )}
                {status.behind > 0 && (
                  <span className="text-status-info-foreground">
                    ↓ {t('git.behind', { count: status.behind })}
                  </span>
                )}
              </>
            )
          ) : (
            <span>{t('git.noUpstream')}</span>
          )}
        </div>
        {status.recentCommits.length > 0 && (
          <div className="mt-0.5">
            {status.recentCommits.map((commit) => (
              <RecentCommitRow
                key={commit.hash}
                commit={commit}
                selectedPath={selection?.revision === commit.hash ? selectedPath : null}
                expanded={expandedCommit === commit.hash}
                files={commitFiles[commitCacheKey(commit.hash)]}
                loading={commitLoading === commitCacheKey(commit.hash)}
                error={commitErrors[commitCacheKey(commit.hash)]}
                loadingLabel={t('git.commitFilesLoading')}
                errorLabel={t('git.commitFilesError')}
                emptyLabel={t('git.commitNoFiles')}
                onToggle={() => void handleCommitToggle(commit)}
                onFileOpen={(filePath) => handleCommitFileClick(commit, filePath)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

interface GitDirectory {
  folders: Map<string, GitDirectory>;
  files: GitChangedFile[];
}

function groupChanges(files: GitChangedFile[]) {
  const root: GitDirectory = { folders: new Map(), files: [] };
  const expanded = new Set<string>();
  for (const file of files) {
    let folder = root;
    let dir = '';
    for (const name of file.path.split('/').slice(0, -1)) {
      dir += name + '/';
      let child = folder.folders.get(dir);
      if (!child) {
        child = { folders: new Map(), files: [] };
        folder.folders.set(dir, child);
        expanded.add(dir);
      }
      folder = child;
    }
    folder.files.push(file);
  }
  return { root, expanded };
}

function ChangedFileTree({ files, selectedPath, onOpen }: {
  files: GitChangedFile[];
  selectedPath?: string | null;
  onOpen: (path: string) => void;
}) {
  const { root, expanded } = useMemo(() => groupChanges(files), [files]);
  return (
    <FileTree
      defaultExpanded={expanded}
      selectedPath={selectedPath ?? ''}
      onSelect={onOpen}
      className="rounded-none border-0"
    >
      <ChangedFileNodes directory={root} />
    </FileTree>
  );
}

function ChangedFileNodes({ directory }: { directory: GitDirectory }) {
  return (
    <>
      {Array.from(directory.folders, ([dir, child]) => (
        <FileTreeFolder key={dir} path={dir} name={path.posix.basename(dir)}>
          <ChangedFileNodes directory={child} />
        </FileTreeFolder>
      ))}
      {directory.files.map(file => {
        const name = path.posix.basename(file.path);
        return (
          <FileTreeFile key={file.path} path={file.path} name={name} className="aria-selected:bg-primary/10">
            <span className={cn('w-4 shrink-0 text-center', markerColor(file.status))}>
              {file.status}
            </span>
            <FileTreeName title={file.path} className="flex-1">{name}</FileTreeName>
            <span className="flex shrink-0 gap-1 text-xs tabular-nums">
              {!!file.additions && <span className="text-status-success-foreground">+{file.additions}</span>}
              {!!file.deletions && <span className="text-status-error-foreground">-{file.deletions}</span>}
            </span>
          </FileTreeFile>
        );
      })}
    </>
  );
}

function RecentCommitRow({
  commit,
  selectedPath,
  expanded,
  files,
  loading,
  error,
  loadingLabel,
  errorLabel,
  emptyLabel,
  onToggle,
  onFileOpen,
}: {
  commit: GitCommit;
  selectedPath?: string | null;
  expanded: boolean;
  files?: GitChangedFile[];
  loading: boolean;
  error?: boolean;
  loadingLabel: string;
  errorLabel: string;
  emptyLabel: string;
  onToggle: () => void;
  onFileOpen: (filePath: string) => void;
}) {
  const subjectRef = useRef<HTMLSpanElement>(null);
  const [isTruncated, setIsTruncated] = useState(false);

  const row = (
    <div
      role="button"
      tabIndex={0}
      aria-expanded={expanded}
      onClick={onToggle}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onToggle();
        }
      }}
      className="flex items-start gap-1.5 rounded px-1 py-1 text-[13px] font-mono leading-[18px] text-muted-foreground cursor-pointer transition-colors hover:bg-muted/50"
      onMouseEnter={() => {
        if (subjectRef.current) {
          setIsTruncated(subjectRef.current.scrollWidth > subjectRef.current.clientWidth);
        }
      }}
      onMouseLeave={() => setIsTruncated(false)}
    >
      <CaretRight size={12} className={cn('mt-0.5 shrink-0', expanded && 'rotate-90')} aria-hidden="true" />
      <span className="shrink-0 text-foreground/70">{commit.hash}</span>
      <span ref={subjectRef} className="flex-1 truncate">{commit.subject}</span>
    </div>
  );

  return <div>
    <Tooltip delayDuration={500}>
      <TooltipTrigger asChild>{row}</TooltipTrigger>
      {isTruncated && (
        <TooltipContent side="left" className="max-w-sm break-words font-mono">
          {commit.subject}
        </TooltipContent>
      )}
    </Tooltip>
    {expanded && (
      <div className="ml-2">
        {loading ? (
          <CommitStateRow>{loadingLabel}</CommitStateRow>
        ) : error ? (
          <CommitStateRow>{errorLabel}</CommitStateRow>
        ) : files?.length ? (
          <ChangedFileTree files={files} selectedPath={selectedPath} onOpen={onFileOpen} />
        ) : (
          <CommitStateRow>{emptyLabel}</CommitStateRow>
        )}
      </div>
    )}
  </div>;
}

function CommitStateRow({ children }: { children: string }) {
  return <div className="px-1 py-1 text-[11px] text-muted-foreground">{children}</div>;
}

function markerColor(status: string): string {
  switch (status) {
    case 'A': return 'text-status-success-foreground';
    case 'D': return 'text-status-error-foreground';
    case 'M': return 'text-status-warning-foreground';
    case '?': return 'text-status-info-foreground';
    default: return 'text-muted-foreground';
  }
}
