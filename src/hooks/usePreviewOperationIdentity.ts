'use client';

import { useCallback, useLayoutEffect, useRef } from 'react';

/** Reject completions from an older preview, including A -> B -> A navigation. */
export function usePreviewOperationIdentity(identity: string): () => () => boolean {
  const state = useRef({ generation: 0 });
  useLayoutEffect(() => {
    const current = state.current;
    current.generation++;
    return () => { current.generation++; };
  }, [identity]);
  return useCallback(() => {
    const generation = state.current.generation;
    return () => state.current.generation === generation;
  }, []);
}
