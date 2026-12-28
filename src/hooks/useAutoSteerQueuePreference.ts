'use client';

import { useSyncExternalStore } from 'react';

export const AUTO_STEER_QUEUE_PREFERENCE_CHANGED_EVENT = 'auto-steer-queue-preference-changed';
export const AUTO_STEER_QUEUE_SETTING_KEY = 'auto_steer_queue';

let currentValue = true;
let initialized = false;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((listener) => listener());
}

export function getAutoSteerQueuePreference(): boolean {
  return currentValue;
}

export function setAutoSteerQueuePreferenceSnapshot(enabled: boolean): void {
  initialized = true;
  if (currentValue === enabled) return;
  currentValue = enabled;
  notify();
}

export function refreshAutoSteerQueuePreference(): Promise<void> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return Promise.resolve();
  }
  if (inflight) return inflight;

  inflight = fetch('/api/settings/app')
    .then((response) => (response.ok ? response.json() : null))
    .then((data) => {
      if (!data) return;
      const next = data.settings?.[AUTO_STEER_QUEUE_SETTING_KEY] !== 'false';
      setAutoSteerQueuePreferenceSnapshot(next);
    })
    .catch(() => {
      // Auto-steer stays enabled by default when settings cannot be read.
    })
    .finally(() => {
      inflight = null;
    });

  return inflight;
}

function subscribe(onChange: () => void): () => void {
  const wasEmpty = listeners.size === 0;
  listeners.add(onChange);

  if (typeof window !== 'undefined') {
    if (wasEmpty) {
      window.addEventListener(AUTO_STEER_QUEUE_PREFERENCE_CHANGED_EVENT, handlePreferenceEvent);
      window.addEventListener('app-settings-changed', handlePreferenceEvent);
    }
    if (!initialized) {
      void refreshAutoSteerQueuePreference();
    }
  }

  return () => {
    listeners.delete(onChange);
    if (typeof window !== 'undefined' && listeners.size === 0) {
      window.removeEventListener(AUTO_STEER_QUEUE_PREFERENCE_CHANGED_EVENT, handlePreferenceEvent);
      window.removeEventListener('app-settings-changed', handlePreferenceEvent);
    }
  };
}

function handlePreferenceEvent(): void {
  void refreshAutoSteerQueuePreference();
}

/**
 * Reset module state for isolated unit tests.
 */
export function resetAutoSteerQueuePreferenceForTest(value = true): void {
  currentValue = value;
  initialized = false;
  inflight = null;
  notify();
}

export function useAutoSteerQueuePreference(): boolean {
  return useSyncExternalStore(
    subscribe,
    getAutoSteerQueuePreference,
    () => true,
  );
}
