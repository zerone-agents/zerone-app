'use client';

import { useState, useCallback, useRef, useEffect } from 'react';

interface UseDraftOptions {
  sessionId?: string;
  debounceMs?: number;
}

export function useDraft({ sessionId, debounceMs = 300 }: UseDraftOptions = {}) {
  const [loaded, setLoaded] = useState<{ sessionId: string; text: string; failed?: boolean }>();
  const current = loaded?.sessionId === sessionId ? loaded : undefined;
  const request = useRef<AbortController | null>(null);
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedRef = useRef<string>('');

  const loadDraft = useCallback(async () => {
    if (!sessionId) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const res = await fetch(`/api/draft?sessionId=${encodeURIComponent(sessionId)}`, { signal: controller.signal });
      if (!res.ok) throw new Error('Draft unavailable');
      const data = await res.json();
      if (controller.signal.aborted) return;
      lastSavedRef.current = data.draft ?? '';
      setLoaded({ sessionId, text: lastSavedRef.current });
    } catch {
      if (!controller.signal.aborted) setLoaded({ sessionId, text: '', failed: true });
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
    if (text === lastSavedRef.current) return;
    saveTimeoutRef.current = setTimeout(() => {
      saveDraft(text);
    }, debounceMs);
  }, [debounceMs, saveDraft]);

  const clearDraft = useCallback(async () => {
    if (!sessionId) return;
    try {
      await fetch(`/api/draft?sessionId=${sessionId}`, { method: 'DELETE' });
      lastSavedRef.current = '';
    } catch {
    }
  }, [sessionId]);

  const updateDraft = useCallback((text: string) => {
    debouncedSave(text);
  }, [debouncedSave]);

  useEffect(() => {
    loadDraft();
    return () => {
      request.current?.abort();
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
      }
    };
  }, [loadDraft]);

  return {
    draft: current?.text ?? '',
    isLoading: !!sessionId && (!current || !!current.failed),
    loadFailed: current?.failed,
    updateDraft,
    clearDraft,
    loadDraft,
  };
}