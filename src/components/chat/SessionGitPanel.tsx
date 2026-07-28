'use client';

import { useState, useEffect, useCallback, useRef, useSyncExternalStore } from 'react';
import path from 'path';
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible';
import { GitBranch } from '@/components/ui/icon';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import { usePanel } from '@/hooks/usePanel';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';
import type { GitChangedFile, GitCommit, GitStatusResponse } from '@/types';

const COLLAPSED_KEY = 'zerone:git-panel-collapsed';
const COLLAPSED_EVENT = 'git-panel-collapse-change';
const POLL_INTERVAL = 10_000;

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
  const { workingDirectory, previewFile, previewMode, setPreviewFile } = usePanel();
  const { t } = useTranslation();
  const [status, setStatus] = useState<GitStatusResponse | null>(null);
  const collapsed = useSyncExternalStore(subscribeCollapse, getCollapsedSnapshot, getCollapsedServerSnapshot);

  const fetchStatus = useCallback(async () => {
    if (!workingDirectory) return;
    try {
      const res = await fetch(`/api/git/status?dir=${encodeURIComponent(workingDirectory)}`);
      if (res.ok) {
        setStatus(await res.json());
      }
    } catch {
      // silently fail
    }
  }, [workingDirectory]);

  useEffect(() => {
    const raf = requestAnimationFrame(() => fetchStatus());
    const interval = window.setInterval(fetchStatus, POLL_INTERVAL);
    const onFocus = () => fetchStatus();
    window.addEventListener('focus', onFocus);
    return () => {
      cancelAnimationFrame(raf);
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [fetchStatus]);

  const handleOpenChange = (open: boolean) => {
    setCollapsed(!open);
  };

  const handleFileClick = (filePath: string) => {
    if (!workingDirectory) return;
    const absPath = path.join(workingDirectory, filePath).replace(/\\/g, '/');
    if (previewFile === absPath && previewMode === 'diff') {
      setPreviewFile(null);
    } else {
      setPreviewFile(absPath, 'diff');
    }
  };

  if (!status || !status.isRepo) return null;

  const branchLabel = status.detached
    ? t('git.detached')
    : status.branch ?? t('git.detached');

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
                  status.dirty ? 'bg-status-warning' : 'bg-status-success'
                )}
                title={status.dirty ? t('git.dirty') : t('git.clean')}
              />
            </div>
          </CollapsibleTrigger>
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
      <CollapsibleContent>
        <div className="max-h-[240px] overflow-y-auto px-1 pb-1">
          {status.changedFiles.length > 0 && (
            <div className="mt-0.5">
              {status.changedFiles.map((file, i) => (
                <ChangedFileRow
                  key={`${file.path}-${i}`}
                  file={file}
                  onOpen={() => handleFileClick(file.path)}
                />
              ))}
            </div>
          )}
          {status.changedFiles.length > 0 && (
            <div className="my-1.5 mx-1 border-t border-border/40" />
          )}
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
                <RecentCommitRow key={commit.hash} commit={commit} />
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

function RecentCommitRow({ commit }: { commit: GitCommit }) {
  const subjectRef = useRef<HTMLSpanElement>(null);
  const [isTruncated, setIsTruncated] = useState(false);

  const row = (
    <div
      className="flex items-start gap-1.5 px-1 py-0.5 text-[12px] font-mono leading-[18px] text-muted-foreground cursor-default"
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

  return (
    <Tooltip delayDuration={500}>
      <TooltipTrigger asChild>{row}</TooltipTrigger>
      {isTruncated && (
        <TooltipContent side="left" className="max-w-sm break-words font-mono">
          {commit.subject}
        </TooltipContent>
      )}
    </Tooltip>
  );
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
