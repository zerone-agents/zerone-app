'use client';

import { useEffect, useRef } from 'react';
import { subscribeFilesystemRuntime } from '@/lib/runtime-websocket-client';

interface UseFileWatcherOptions {
  filePath: string;
  baseDir?: string;
  onChange: () => void;
  enabled?: boolean;
}

export function useFileWatcher({ filePath, baseDir, onChange, enabled = true }: UseFileWatcherOptions) {
  const onChangeRef = useRef(onChange);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const subscriptionIdRef = useRef(`file:${crypto.randomUUID()}`);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!enabled || !filePath) {
      return;
    }

    const unsubscribe = subscribeFilesystemRuntime(subscriptionIdRef.current, {
      kind: 'file',
      path: filePath,
      baseDir,
    }, (event) => {
      if (event.type !== 'resource.event') return;
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        onChangeRef.current();
      }, 300);
    });

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      unsubscribe();
    };
  }, [filePath, baseDir, enabled]);
}
