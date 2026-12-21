'use client';

import { useEffect, useState } from 'react';
import { getGitPanelCache, updateGitPanelCache } from '@/lib/git-panel-cache';
import type { GitStatusResponse } from '@/types';

interface WorkspaceGit {
  directory: string;
  isRepo: boolean | null;
  status: GitStatusResponse | null;
}

/** The launcher and tab bar only need a probe. Fetch file stats when reviewing diffs. */
export function useWorkspaceGit(directory: string, open: boolean, reviewing: boolean) {
  const [result, setResult] = useState<WorkspaceGit | null>(null);
  // Returning to A before B's probe finishes must still require a fresh check of A.
  if (result && result.directory !== directory) setResult(null);
  const loadStatus = reviewing && result?.directory === directory && result.isRepo === true;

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
        const current = isRepo ? status ?? getGitPanelCache(directory).status : null;
        setResult(previous => previous?.directory === directory && previous.isRepo === isRepo && previous.status === current
          ? previous
          : { directory, isRepo, status: current });
      } catch {
        // A failed probe should allow other tabs to open, not delete a saved diffs tab.
        if (!signal.aborted) setResult(previous => previous ?? { directory, isRepo: null, status: null });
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
  }, [directory, open, loadStatus]);

  return result?.directory === directory ? result : null;
}
