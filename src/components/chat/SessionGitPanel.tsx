'use client';

import { useState, useRef } from 'react';
import path from 'path';
import { GitBranch } from '@/components/ui/icon';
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
    <div className="flex min-h-0 flex-col">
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
          <div className="mt-0.5">
            {status.changedFiles.map((file, i) => (
              <ChangedFileRow
                key={`${file.path}-${i}`}
                file={file}
                selected={!selection?.revision && selectedPath === file.path}
                onOpen={() => handleFileClick(file.path)}
              />
            ))}
          </div>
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

function ChangedFileRow({ file, selected, onOpen }: { file: GitChangedFile; selected: boolean; onOpen: () => void }) {
  const pathRef = useRef<HTMLSpanElement>(null);
  const [isTruncated, setIsTruncated] = useState(false);

  const checkTruncation = () => {
    if (pathRef.current) {
      setIsTruncated(pathRef.current.scrollWidth > pathRef.current.clientWidth);
    }
  };

  const row = (
    <div
      role="button"
      aria-pressed={selected}
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpen();
        }
      }}
      onMouseEnter={checkTruncation}
      onMouseLeave={() => setIsTruncated(false)}
      className={cn('flex cursor-pointer items-start gap-1.5 rounded px-1 py-1 font-mono text-[13px] leading-[18px] transition-colors',
        selected ? 'bg-primary/10' : 'hover:bg-muted/50')}
    >
      <span className={cn('shrink-0 w-3 text-center', markerColor(file.status))}>
        {markerFor(file.status)}
      </span>
      <span ref={pathRef} className="flex-1 truncate text-foreground/70">{file.path}</span>
      <span className="shrink-0 flex items-center gap-1 tabular-nums">
        {file.additions !== undefined && file.additions > 0 && (
          <span className="text-status-success-foreground">+{file.additions}</span>
        )}
        {file.deletions !== undefined && file.deletions > 0 && (
          <span className="text-status-error-foreground">-{file.deletions}</span>
        )}
      </span>
    </div>
  );

  return (
    <Tooltip delayDuration={500}>
      <TooltipTrigger asChild>{row}</TooltipTrigger>
      {isTruncated && (
        <TooltipContent side="left" className="max-w-sm break-words">
          <span className="font-mono">{file.path}</span>
        </TooltipContent>
      )}
    </Tooltip>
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
          files.map((file, index) => (
            <ChangedFileRow
              key={`${file.path}-${index}`}
              file={file}
              selected={selectedPath === file.path}
              onOpen={() => onFileOpen(file.path)}
            />
          ))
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

function markerFor(status: string): string {
  switch (status) {
    case 'M': return 'M';
    case 'A': return 'A';
    case 'D': return 'D';
    case 'R': return 'R';
    case 'C': return 'C';
    case '?': return '?';
    case 'U': return 'U';
    default: return status;
  }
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
