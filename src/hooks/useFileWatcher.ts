'use client';

import { useEffect, useRef } from 'react';

interface UseFileWatcherOptions {
  filePath: string;
  baseDir?: string;
  onChange: () => void;
  enabled?: boolean;
}

export function useFileWatcher({ filePath, baseDir, onChange, enabled = true }: UseFileWatcherOptions) {
  const onChangeRef = useRef(onChange);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!enabled || !filePath) {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
      return;
    }

    const params = new URLSearchParams();
    params.set('path', filePath);
    if (baseDir) {
      params.set('baseDir', baseDir);
    }

    const es = new EventSource(`/api/files/watch?${params.toString()}`);
    eventSourceRef.current = es;

    es.addEventListener('filechange', () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        onChangeRef.current();
      }, 300);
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
  }, [filePath, baseDir, enabled]);
}
