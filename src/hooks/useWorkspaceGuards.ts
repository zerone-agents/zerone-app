'use client';

import { useCallback, useState } from 'react';

export type WorkspaceDiscardGuard = () => boolean;

/** Owns the per-Tab discard-guard registry independently of session persistence. */
export function useWorkspaceGuards() {
  const [guards] = useState(() => new Map<string, WorkspaceDiscardGuard>());

  const clearGuards = useCallback(() => {
    guards.clear();
  }, [guards]);

  const registerDiscardGuard = useCallback((tabId: string, guard: WorkspaceDiscardGuard | null) => {
    if (guard) guards.set(tabId, guard);
    else guards.delete(tabId);
  }, [guards]);

  const confirmNavigation = useCallback(() => {
    for (const guard of guards.values()) {
      if (!guard()) return false;
    }
    return true;
  }, [guards]);

  return {
    guards,
    clearGuards,
    registerDiscardGuard,
    confirmNavigation,
  };
}
