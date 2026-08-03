'use client';

import { useEffect, useRef } from 'react';
import { subscribeFilesystemRuntime } from '@/lib/runtime-websocket-client';

interface UseDirectoryWatcherOptions {
  directory: string;
  onChange: () => void;
  enabled?: boolean;
}

export function useDirectoryWatcher({ directory, onChange, enabled = true }: UseDirectoryWatcherOptions) {
  const onChangeRef = useRef(onChange);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const subscriptionIdRef = useRef(`directory:${crypto.randomUUID()}`);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!enabled || !directory) {
      return;
    }

    const unsubscribe = subscribeFilesystemRuntime(subscriptionIdRef.current, {
      kind: 'directory',
      path: directory,
      baseDir: directory,
    }, (event) => {
      if (event.type !== 'resource.event') return;
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        onChangeRef.current();
      }, 500);
    });

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      unsubscribe();
    };
  }, [directory, enabled]);
}
