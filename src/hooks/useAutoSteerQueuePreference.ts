'use client';

import { useSyncExternalStore } from 'react';

export const AUTO_STEER_QUEUE_PREFERENCE_CHANGED_EVENT = 'auto-steer-queue-preference-changed';
export const AUTO_STEER_QUEUE_SETTING_KEY = 'auto_steer_queue';

export interface AutoSteerQueuePreferenceState {
  enabled: boolean;
  loaded: boolean;
}

const DEFAULT_UNLOADED_STATE: AutoSteerQueuePreferenceState = {
  enabled: true,
  loaded: false,
};

let snapshot: AutoSteerQueuePreferenceState = DEFAULT_UNLOADED_STATE;
let generation = 0;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((listener) => listener());
}

function updateSnapshot(next: AutoSteerQueuePreferenceState): void {
  if (snapshot.enabled === next.enabled && snapshot.loaded === next.loaded) {
    return;
  }
  snapshot = next;
  notify();
}

export function getAutoSteerQueuePreferenceState(): AutoSteerQueuePreferenceState {
  return snapshot;
}

export function getAutoSteerQueuePreference(): boolean {
  return snapshot.enabled;
}

export function getAutoSteerQueuePreferenceGeneration(): number {
  return generation;
}

/**
 * Commit a confirmed preference value (e.g. after saving in Settings) and
 * advance generation so any in-flight GET started earlier is discarded.
 */
export function setAutoSteerQueuePreferenceSnapshot(enabled: boolean): number {
  generation += 1;
  inflight = null;
  updateSnapshot({ enabled, loaded: true });
  return generation;
}

export function refreshAutoSteerQueuePreference(): Promise<void> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return Promise.resolve();
  }
  if (inflight) return inflight;

  const requestGeneration = generation;
  const promise = fetch('/api/settings/app')
    .then((response) => (response.ok ? response.json() : null))
    .then((data) => {
      if (requestGeneration !== generation) return;
      if (!data) return;
      const next = data.settings?.[AUTO_STEER_QUEUE_SETTING_KEY] !== 'false';
      updateSnapshot({ enabled: next, loaded: true });
    })
    .catch(() => {
      // Keep loaded=false when unconfirmed so Enter queues safely without auto-steering.
    })
    .finally(() => {
      if (inflight === promise) {
        inflight = null;
      }
    });

  inflight = promise;
  return promise;
}

function handlePreferenceEvent(): void {
  void refreshAutoSteerQueuePreference();
}

function subscribe(onChange: () => void): () => void {
  const wasEmpty = listeners.size === 0;
  listeners.add(onChange);

  if (typeof window !== 'undefined') {
    if (wasEmpty) {
      window.addEventListener(AUTO_STEER_QUEUE_PREFERENCE_CHANGED_EVENT, handlePreferenceEvent);
      window.addEventListener('app-settings-changed', handlePreferenceEvent);
    }
    if (!snapshot.loaded) {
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

/**
 * Reset module state for isolated unit tests.
 */
export function resetAutoSteerQueuePreferenceForTest(
  state: boolean | AutoSteerQueuePreferenceState = { enabled: true, loaded: false },
): void {
  const next = typeof state === 'boolean' ? { enabled: state, loaded: true } : state;
  generation += 1;
  inflight = null;
  snapshot = next;
  notify();
}

export function useAutoSteerQueuePreferenceState(): AutoSteerQueuePreferenceState {
  return useSyncExternalStore(
    subscribe,
    getAutoSteerQueuePreferenceState,
    () => DEFAULT_UNLOADED_STATE,
  );
}

export function useAutoSteerQueuePreference(): boolean {
  return useAutoSteerQueuePreferenceState().enabled;
}
