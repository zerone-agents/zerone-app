'use client';

import { useCallback } from 'react';
import { useAppRouter } from './useAppRouter';
import {
  useScopedAsyncRequest,
  type ScopedAsyncRequest,
} from './useScopedAsyncRequest';
import type {
  NavigationApproval,
  NavigationIntent,
} from '@/lib/workspace-navigation/approval';

export interface ScopedNavigationRequest extends ScopedAsyncRequest {
  readonly approval: NavigationApproval;
}

export type StartScopedNavigationRequest = (
  intent: Omit<NavigationIntent, 'isActive'>,
) => ScopedNavigationRequest | null;

/** Adds a caller-owned navigation approval to a scoped async request. */
export function useScopedNavigationRequest(sourceKey: string): StartScopedNavigationRequest {
  const router = useAppRouter();
  const startAsyncRequest = useScopedAsyncRequest(sourceKey);

  return useCallback((intent) => {
    const request = startAsyncRequest();
    if (!request) return null;
    const approval = router.confirm({ ...intent, isActive: request.isActive });
    if (!approval) {
      request.dispose();
      return null;
    }
    return { ...request, approval };
  }, [router, startAsyncRequest]);
}
