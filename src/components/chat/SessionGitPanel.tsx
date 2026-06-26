'use client';

import { useState, useEffect, useCallback, useSyncExternalStore } from 'react';
import path from 'path';
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible';
import { GitBranch } from '@/components/ui/icon';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import { usePanel } from '@/hooks/usePanel';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';
import type { GitStatusResponse } from '@/types';

const COLLAPSED_KEY = 'yione:git-panel-collapsed';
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
  const { workingDirectory } = usePanel();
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
    if (window.electronAPI?.preview?.open) {
      window.electronAPI.preview.open(absPath, workingDirectory, 'diff').catch(() => {});
    } else {
      const params = new URLSearchParams({
        path: absPath,
        baseDir: workingDirectory,
        mode: 'diff',
      });
      window.open(`/preview?${params.toString()}`, '_blank');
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
      className="border-t border-border/40"
    >
      <CollapsibleTrigger asChild>
        <div className="flex items-center gap-1.5 px-2 py-1.5 cursor-pointer select-none font-mono bg-muted/40 hover:bg-muted/50 text-[13px] text-muted-foreground">
          <GitBranch
            size={13}
            weight="bold"
            className="shrink-0 text-muted-foreground"
          />
          <span className="flex-1 truncate font-medium text-foreground">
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
      <CollapsibleContent>
        <div className="max-h-[240px] overflow-y-auto px-2 pb-2">
          {status.changedFiles.length > 0 && (
            <div className="mt-0.5">
              {status.changedFiles.map((f, i) => (
                <Tooltip key={`${f.path}-${i}`} delayDuration={500}>
                  <TooltipTrigger asChild>
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => handleFileClick(f.path)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleFileClick(f.path);
                        }
                      }}
                      className="flex items-start gap-1.5 px-0.5 py-0.5 text-[12px] font-mono leading-[18px] cursor-pointer hover:bg-muted/50"
                    >
                      <span className={cn('shrink-0 w-3 text-center', markerColor(f.status))}>
                        {markerFor(f.status)}
                      </span>
                      <span className="flex-1 truncate text-foreground/70">{f.path}</span>
                      <span className="shrink-0 flex items-center gap-1 tabular-nums">
                        {f.additions !== undefined && f.additions > 0 && (
                          <span className="text-status-success-foreground">+{f.additions}</span>
                        )}
                        {f.deletions !== undefined && f.deletions > 0 && (
                          <span className="text-status-error-foreground">-{f.deletions}</span>
                        )}
                      </span>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent side="left" className="max-w-sm break-words">
                    <span className="font-mono">{f.path}</span>
                  </TooltipContent>
                </Tooltip>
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
              {status.recentCommits.map((c) => (
                <Tooltip key={c.hash} delayDuration={500}>
                  <TooltipTrigger asChild>
                    <div className="flex items-start gap-1.5 px-1 py-0.5 text-[12px] font-mono leading-[18px] text-muted-foreground cursor-default">
                      <span className="shrink-0 text-foreground/70">{c.hash}</span>
                      <span className="flex-1 truncate">{c.subject}</span>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent side="left" className="max-w-sm break-words font-mono">
                    {c.subject}
                  </TooltipContent>
                </Tooltip>
              ))}
            </div>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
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
