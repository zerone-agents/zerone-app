'use client';

import { useEffect, useRef } from 'react';

interface UseDirectoryWatcherOptions {
  directory: string;
  onChange: () => void;
  enabled?: boolean;
}

export function useDirectoryWatcher({ directory, onChange, enabled = true }: UseDirectoryWatcherOptions) {
  const onChangeRef = useRef(onChange);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!enabled || !directory) {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
      return;
    }

    const es = new EventSource(`/api/files/watch-dir?path=${encodeURIComponent(directory)}&baseDir=${encodeURIComponent(directory)}`);
    eventSourceRef.current = es;

    es.addEventListener('dirchange', () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        onChangeRef.current();
      }, 500);
    });

    es.onerror = () => {
      // EventSource auto-reconnects
    };

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      es.close();
      eventSourceRef.current = null;
    };
  }, [directory, enabled]);
}
