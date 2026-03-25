'use client';

import { useState, useCallback, useRef, useEffect } from 'react';

interface UseDraftOptions {
  sessionId?: string;
  debounceMs?: number;
}

export function useDraft({ sessionId, debounceMs = 300 }: UseDraftOptions = {}) {
  const [draft, setDraft] = useState<string>('');
  const [isLoading, setIsLoading] = useState(false);
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedRef = useRef<string>('');

  const loadDraft = useCallback(async () => {
    if (!sessionId) return;
    setIsLoading(true);
    try {
      const res = await fetch(`/api/draft?sessionId=${sessionId}`);
      const data = await res.json();
      setDraft(data.draft ?? '');
      lastSavedRef.current = data.draft ?? '';
    } catch {
    } finally {
      setIsLoading(false);
    }
  }, [sessionId]);

  const saveDraft = useCallback(async (text: string) => {
    if (!sessionId) return;
    try {
      await fetch('/api/draft', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, draftText: text }),
      });
      lastSavedRef.current = text;
    } catch {
    }
  }, [sessionId]);

  const debouncedSave = useCallback((text: string) => {
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
    }
    // Use a sentinel that won't match any real text value
    if (lastSavedRef.current !== null && text === lastSavedRef.current) return;
    saveTimeoutRef.current = setTimeout(() => {
      saveDraft(text);
    }, debounceMs);
  }, [debounceMs, saveDraft]);

  const clearDraft = useCallback(async () => {
    if (!sessionId) return;
    try {
      await fetch(`/api/draft?sessionId=${sessionId}`, { method: 'DELETE' });
      setDraft('');
      lastSavedRef.current = '';
    } catch {
    }
  }, [sessionId]);

  const updateDraft = useCallback((text: string) => {
    setDraft(text);
    debouncedSave(text);
  }, [debouncedSave]);

  useEffect(() => {
    loadDraft();
    return () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
      }
    };
  }, [loadDraft]);

  return {
    draft,
    isLoading,
    updateDraft,
    clearDraft,
    loadDraft,
  };
}