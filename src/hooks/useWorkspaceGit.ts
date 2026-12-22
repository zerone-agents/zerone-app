'use client';

import { useEffect, useState } from 'react';
import { getGitPanelCache, updateGitPanelCache } from '@/lib/git-panel-cache';
import type { GitStatusResponse } from '@/types';

interface WorkspaceGit {
  sessionId: string;
  directory: string;
  isRepo: boolean | null;
  status: GitStatusResponse | null;
}

/** The launcher and tab bar only need a probe. Fetch file stats when reviewing diffs. */
export function useWorkspaceGit(sessionId: string, directory: string, open: boolean, reviewing: boolean) {
  const [result, setResult] = useState<WorkspaceGit | null>(null);
  // A previous session's negative probe must not discard a newly restored tab.
  const current = result && result.sessionId === sessionId && result.directory === directory ? result : null;
  if (result && !current) setResult(null);
  const loadStatus = reviewing && current?.isRepo === true;

  useEffect(() => {
    if (!directory || !open) return;
    const params = new URLSearchParams({ dir: directory });
    if (!loadStatus) params.set('probe', '1');
    let pending: AbortController | undefined;
    const refresh = async () => {
      pending?.abort();
      pending = new AbortController();
      const { signal } = pending;
      try {
        const response = await fetch(`/api/git/status?${params}`, { signal });
        if (!response.ok) throw new Error('Git status unavailable');
        const data: GitStatusResponse | Pick<GitStatusResponse, 'isRepo'> = await response.json();
        if (signal.aborted) return;
        const isRepo = data.isRepo;
        if (typeof isRepo !== 'boolean') throw new Error('Invalid Git status');
        const status = isRepo && 'changedFiles' in data ? data : null;
        if (status || !isRepo) updateGitPanelCache(directory, { status });
        const currentStatus = isRepo ? status ?? getGitPanelCache(directory).status : null;
        setResult(previous => previous && previous.sessionId === sessionId && previous.directory === directory
          && previous.isRepo === isRepo && previous.status === currentStatus
          ? previous
          : { sessionId, directory, isRepo, status: currentStatus });
      } catch {
        // A failed probe should allow other tabs to open, not delete a saved diffs tab.
        if (!signal.aborted) setResult(previous => previous ?? { sessionId, directory, isRepo: null, status: null });
      } finally {
        if (!signal.aborted) pending = undefined;
      }
    };
    void refresh();
    const timer = setInterval(() => { if (!pending) void refresh(); }, 10_000);
    window.addEventListener('focus', refresh);
    return () => {
      pending?.abort();
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [sessionId, directory, open, loadStatus]);

  return current;
}
