'use client';

import { useState, useEffect, useCallback, useRef, useSyncExternalStore } from 'react';
import path from 'path';
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible';
import { GitBranch } from '@/components/ui/icon';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import { usePanel } from '@/hooks/usePanel';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';
import { getGitPanelCache, updateGitPanelCache } from '@/lib/git-panel-cache';
import {
  createDirectoryRequestGuard,
  createLatestDirectoryRequestGuard,
  resolveSessionDirectory,
} from '@/lib/session-directory';
import type { GitChangedFile, GitCommit, GitCommitFilesResponse, GitStatusResponse } from '@/types';

const COLLAPSED_KEY = 'zerone:git-panel-collapsed';
const COLLAPSED_EVENT = 'git-panel-collapse-change';
const POLL_INTERVAL = 10_000;

interface DirectoryGitStatus {
  directory: string;
  status: GitStatusResponse | null;
}

function subscribeCollapse(cb: () => void) {
  window.addEventListener(COLLAPSED_EVENT, cb);
  return () => window.removeEventListener(COLLAPSED_EVENT, cb);
}

function getCollapsedSnapshot(): boolean {
  try { return localStorage.getItem(COLLAPSED_KEY) === 'true'; } catch { return false; }
}

function getCollapsedServerSnapshot(): boolean {
  return false;
}

function setCollapsed(value: boolean) {
  try { localStorage.setItem(COLLAPSED_KEY, String(value)); } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent(COLLAPSED_EVENT));
}

export function SessionGitPanel() {
  const { workingDirectory, workspaceDirectory, previewFile, previewMode, previewRevision, setPreviewFile } = usePanel();
  const { t } = useTranslation();
  const directory = resolveSessionDirectory(workingDirectory, workspaceDirectory);
  const requestGuardRef = useRef(createDirectoryRequestGuard(directory));
  const statusRequestGuardRef = useRef(createLatestDirectoryRequestGuard(directory));
  requestGuardRef.current.update(directory);
  statusRequestGuardRef.current.update(directory);
  const initialCache = getGitPanelCache(directory);
  const [statusState, setStatusState] = useState<DirectoryGitStatus>({
    directory,
    status: initialCache.status,
  });
  const [expandedCommit, setExpandedCommit] = useState<string | null>(initialCache.expandedCommit);
  const [commitFiles, setCommitFiles] = useState<Record<string, GitChangedFile[]>>(initialCache.commitFiles);
  const [commitLoading, setCommitLoading] = useState<string | null>(null);
  const [commitErrors, setCommitErrors] = useState<Record<string, boolean>>(initialCache.commitErrors);
  const collapsed = useSyncExternalStore(subscribeCollapse, getCollapsedSnapshot, getCollapsedServerSnapshot);

  const fetchStatus = useCallback(async () => {
    if (!directory) return;
    const request = statusRequestGuardRef.current.capture();
    const requestDirectory = request.directory;
    try {
      const res = await fetch(`/api/git/status?dir=${encodeURIComponent(requestDirectory)}`);
      if (res.ok) {
        const nextStatus = await res.json() as GitStatusResponse;
        if (!statusRequestGuardRef.current.accepts(request)) return;
        setStatusState({ directory: requestDirectory, status: nextStatus });
        updateGitPanelCache(requestDirectory, { status: nextStatus });
      }
    } catch {
      // silently fail
    }
  }, [directory]);

  useEffect(() => {
    const cached = getGitPanelCache(directory);
    setStatusState({ directory, status: cached.status });
    setExpandedCommit(cached.expandedCommit);
    setCommitFiles(cached.commitFiles);
    setCommitErrors(cached.commitErrors);
    setCommitLoading(null);
  }, [directory]);

  useEffect(() => {
    const raf = getGitPanelCache(directory).status
      ? null
      : requestAnimationFrame(() => fetchStatus());
    const interval = window.setInterval(fetchStatus, POLL_INTERVAL);
    const onFocus = () => fetchStatus();
    window.addEventListener('focus', onFocus);
    return () => {
      if (raf !== null) cancelAnimationFrame(raf);
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [fetchStatus, directory]);

  const handleOpenChange = (open: boolean) => {
    setCollapsed(!open);
  };

  const handleFileClick = (filePath: string) => {
    if (!directory) return;
    const absPath = path.join(directory, filePath).replace(/\\/g, '/');
    if (previewFile === absPath && previewMode === 'diff') {
      setPreviewFile(null);
    } else {
      setPreviewFile(absPath, 'diff');
    }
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
    if (previewFile === absPath && previewMode === 'diff' && previewRevision === commit.hash) {
      setPreviewFile(null);
    } else {
      setPreviewFile(absPath, 'diff', commit.hash);
    }
  };

  const visibleStatus = statusState.directory === directory ? statusState.status : null;
  if (!visibleStatus || !visibleStatus.isRepo) return null;

  const branchLabel = visibleStatus.detached
    ? t('git.detached')
    : visibleStatus.branch ?? t('git.detached');

  return (
    <Collapsible
      open={!collapsed}
      onOpenChange={handleOpenChange}
    >
      <Tooltip delayDuration={500}>
        <TooltipTrigger asChild>
          <CollapsibleTrigger asChild>
            <div className="flex items-center gap-1.5 px-2 py-1.5 cursor-pointer select-none font-mono bg-primary/5 hover:bg-primary/10 text-[13px] text-primary/80">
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
                  visibleStatus.dirty ? 'bg-status-warning' : 'bg-status-success'
                )}
                title={visibleStatus.dirty ? t('git.dirty') : t('git.clean')}
              />
            </div>
          </CollapsibleTrigger>
        </TooltipTrigger>
        <TooltipContent side="left" className="max-w-sm">
          <div className="max-h-64 overflow-y-auto font-mono text-xs">
            {visibleStatus.localBranches.map((branch) => (
              <div
                key={branch}
                className={cn(
                  'py-0.5',
                  branch === visibleStatus.branch && 'font-semibold text-primary',
                )}
              >
                {branch}
              </div>
            ))}
          </div>
        </TooltipContent>
      </Tooltip>
      <CollapsibleContent>
        <div className="max-h-[240px] overflow-y-auto px-1 pb-1">
          {visibleStatus.changedFiles.length > 0 && (
            <div className="mt-0.5">
              {visibleStatus.changedFiles.map((file, i) => (
                <ChangedFileRow
                  key={`${file.path}-${i}`}
                  file={file}
                  onOpen={() => handleFileClick(file.path)}
                />
              ))}
            </div>
          )}
          {visibleStatus.changedFiles.length > 0 && (
            <div className="my-1.5 mx-1 border-t border-border/40" />
          )}
          <div className="flex items-center gap-3 px-1 py-0.5 text-[12px] text-muted-foreground font-mono">
            {visibleStatus.hasUpstream ? (
              visibleStatus.ahead === 0 && visibleStatus.behind === 0 ? (
                <span>{t('git.upToDate')}</span>
              ) : (
                <>
                  {visibleStatus.ahead > 0 && (
                    <span className="text-status-success-foreground">
                      ↑ {t('git.ahead', { count: visibleStatus.ahead })}
                    </span>
                  )}
                  {visibleStatus.behind > 0 && (
                    <span className="text-status-info-foreground">
                      ↓ {t('git.behind', { count: visibleStatus.behind })}
                    </span>
                  )}
                </>
              )
            ) : (
              <span>{t('git.noUpstream')}</span>
            )}
          </div>
          {visibleStatus.recentCommits.length > 0 && (
            <div className="mt-0.5">
              {visibleStatus.recentCommits.map((commit) => (
                <RecentCommitRow
                  key={commit.hash}
                  commit={commit}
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
      </CollapsibleContent>
    </Collapsible>
  );
}

function ChangedFileRow({ file, onOpen }: { file: GitChangedFile; onOpen: () => void }) {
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
      className="flex items-start gap-1.5 rounded px-0.5 py-0.5 text-[12px] font-mono leading-[18px] cursor-pointer transition-colors hover:bg-muted/50"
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
      className="flex items-start gap-1.5 rounded px-1 py-0.5 text-[12px] font-mono leading-[18px] text-muted-foreground cursor-pointer transition-colors hover:bg-muted/50"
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
