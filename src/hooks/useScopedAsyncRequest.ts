'use client';

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { navigationSourceRouteKey } from '@/lib/navigation/source-route';

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export interface ScopedAsyncRequest {
  readonly signal: AbortSignal;
  isActive: () => boolean;
  dispose: () => void;
}

export type StartScopedAsyncRequest = () => ScopedAsyncRequest | null;

function readLiveSourceToken(): string | null {
  if (typeof window === 'undefined') return null;
  return navigationSourceRouteKey(window.location.href, window.location.href);
}

/**
 * Binds async work to one caller/source generation. Changing the React source,
 * unmounting, or moving the live URL route aborts pending requests and makes
 * stale completions inert before they can trigger side effects.
 */
export function useScopedAsyncRequest(sourceKey: string): StartScopedAsyncRequest {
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

  return useCallback(() => {
    if (!mountedRef.current) return null;
    const generation = generationRef.current;
    const requestSourceKey = sourceKeyRef.current;
    const requestLiveSource = readLiveSourceToken();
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
      && requestLiveSource === readLiveSourceToken()
      && !controller.signal.aborted;

    return {
      signal: controller.signal,
      isActive,
      dispose: () => {
        disposed = true;
        controller.abort();
        removeController();
      },
    };
  }, []);
}
