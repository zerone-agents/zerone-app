import type { GitChangedFile, GitStatusResponse } from '@/types';

export interface GitPanelCacheEntry {
  status: GitStatusResponse | null;
  expandedCommit: string | null;
  commitFiles: Record<string, GitChangedFile[]>;
  commitErrors: Record<string, boolean>;
}

const GLOBAL_KEY = '__zerone_git_panel_cache__' as const;
const cache = (
  (globalThis as Record<string, unknown>)[GLOBAL_KEY] as Map<string, GitPanelCacheEntry> | undefined
) ?? new Map<string, GitPanelCacheEntry>();
(globalThis as Record<string, unknown>)[GLOBAL_KEY] = cache;

function emptyEntry(): GitPanelCacheEntry {
  return {
    status: null,
    expandedCommit: null,
    commitFiles: {},
    commitErrors: {},
  };
}

export function getGitPanelCache(directory: string): GitPanelCacheEntry {
  return cache.get(directory) ?? emptyEntry();
}

export function getVisibleGitStatus(
  directory: string,
  statusDirectory: string,
  status: GitStatusResponse | null,
): GitStatusResponse | null {
  return directory === statusDirectory ? status : null;
}

export function updateGitPanelCache(
  directory: string,
  update: Partial<GitPanelCacheEntry>,
): GitPanelCacheEntry {
  const next = { ...getGitPanelCache(directory), ...update };
  cache.set(directory, next);
  return next;
}

export function clearGitPanelCache(): void {
  cache.clear();
}
