'use client';

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useAppRouter } from './useAppRouter';
import type {
  NavigationApproval,
  NavigationIntent,
} from '@/lib/workspace-navigation/approval';

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export interface ScopedNavigationRequest {
  readonly approval: NavigationApproval;
  readonly signal: AbortSignal;
  isActive: () => boolean;
  dispose: () => void;
}

export type StartScopedNavigationRequest = (
  intent: NavigationIntent,
) => ScopedNavigationRequest | null;

/**
 * Binds an approval and its async work to one caller/source generation.
 * Changing the source or unmounting aborts every pending request and makes
 * stale completions inert before they can trigger navigation or side effects.
 */
export function useScopedNavigationRequest(sourceKey: string): StartScopedNavigationRequest {
  const router = useAppRouter();
  const sourceKeyRef = useRef(sourceKey);
  const mountedRef = useRef(false);
  const generationRef = useRef(0);
  const controllersRef = useRef(new Set<AbortController>());

  const invalidate = useCallback(() => {
    generationRef.current += 1;
    for (const controller of controllersRef.current) controller.abort();
    controllersRef.current.clear();
  }, []);

  useIsomorphicLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      invalidate();
    };
  }, [invalidate]);

  useIsomorphicLayoutEffect(() => {
    if (sourceKeyRef.current === sourceKey) return;
    sourceKeyRef.current = sourceKey;
    invalidate();
  }, [sourceKey, invalidate]);

  return useCallback((intent) => {
    const generation = generationRef.current;
    const requestSourceKey = sourceKeyRef.current;
    const controller = new AbortController();
    controllersRef.current.add(controller);
    let disposed = false;

    const removeController = () => {
      controllersRef.current.delete(controller);
    };
    controller.signal.addEventListener('abort', removeController, { once: true });

    const isActive = () => !disposed
      && mountedRef.current
      && generationRef.current === generation
      && sourceKeyRef.current === requestSourceKey
      && !controller.signal.aborted;

    const approval = router.confirm({ ...intent, isActive });
    if (!approval) {
      disposed = true;
      removeController();
      return null;
    }

    return {
      approval,
      signal: controller.signal,
      isActive,
      dispose: () => {
        disposed = true;
        removeController();
      },
    };
  }, [router]);
}
