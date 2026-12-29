'use client';

import { useSyncExternalStore } from 'react';

export const AUTO_APPROVE_CHANGED_EVENT = 'auto-approve-changed';
export const AUTO_APPROVE_SETTING_KEY = 'dangerously_skip_permissions';

export interface AutoApproveWarningState {
  enabled: boolean;
  loaded: boolean;
}

const DEFAULT_UNLOADED_STATE: AutoApproveWarningState = {
  enabled: false,
  loaded: false,
};

let snapshot: AutoApproveWarningState = DEFAULT_UNLOADED_STATE;
let generation = 0;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((listener) => listener());
}

function updateSnapshot(next: AutoApproveWarningState): void {
  if (snapshot.enabled === next.enabled && snapshot.loaded === next.loaded) {
    return;
  }
  snapshot = next;
  notify();
}

export function getAutoApproveWarningState(): AutoApproveWarningState {
  return snapshot;
}

export function getAutoApproveWarning(): boolean {
  return snapshot.enabled;
}

/**
 * Commit a confirmed setting value (e.g. after saving in Settings) and
 * advance generation so any in-flight GET started earlier is discarded.
 */
export function setAutoApproveWarningSnapshot(enabled: boolean): number {
  generation += 1;
  inflight = null;
  updateSnapshot({ enabled, loaded: true });
  return generation;
}

export function refreshAutoApproveWarning(options?: { force?: boolean }): Promise<void> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return Promise.resolve();
  }
  const force = options?.force === true;
  if (force) {
    generation += 1;
    inflight = null;
  } else if (inflight) {
    return inflight;
  }

  const requestGeneration = generation;
  const promise = fetch('/api/settings/app')
    .then((response) => (response.ok ? response.json() : null))
    .then((data) => {
      if (requestGeneration !== generation) return;
      if (!data) {
        if (force) {
          updateSnapshot({ enabled: snapshot.enabled, loaded: false });
        }
        return;
      }
      const next = data.settings?.[AUTO_APPROVE_SETTING_KEY] === 'true';
      updateSnapshot({ enabled: next, loaded: true });
    })
    .catch(() => {
      // On forced reconcile failure, mark unloaded so next focus/route retries cleanly.
      if (force && requestGeneration === generation) {
        updateSnapshot({ enabled: snapshot.enabled, loaded: false });
      }
    })
    .finally(() => {
      if (inflight === promise) {
        inflight = null;
      }
    });

  inflight = promise;
  return promise;
}

function handleSettingEvent(): void {
  void refreshAutoApproveWarning();
}

function handleWindowFocus(): void {
  if (!snapshot.loaded) {
    void refreshAutoApproveWarning();
  }
}

function subscribe(onChange: () => void): () => void {
  const wasEmpty = listeners.size === 0;
  listeners.add(onChange);

  if (typeof window !== 'undefined') {
    if (wasEmpty) {
      window.addEventListener(AUTO_APPROVE_CHANGED_EVENT, handleSettingEvent);
      window.addEventListener('app-settings-changed', handleSettingEvent);
      window.addEventListener('focus', handleWindowFocus);
    }
    if (!snapshot.loaded) {
      void refreshAutoApproveWarning();
    }
  }

  return () => {
    listeners.delete(onChange);
    if (typeof window !== 'undefined' && listeners.size === 0) {
      window.removeEventListener(AUTO_APPROVE_CHANGED_EVENT, handleSettingEvent);
      window.removeEventListener('app-settings-changed', handleSettingEvent);
      window.removeEventListener('focus', handleWindowFocus);
    }
  };
}

/**
 * Reset module state for isolated unit tests.
 */
export function resetAutoApproveWarningForTest(
  state: boolean | AutoApproveWarningState = { enabled: false, loaded: false },
): void {
  const next = typeof state === 'boolean' ? { enabled: state, loaded: true } : state;
  generation += 1;
  inflight = null;
  snapshot = next;
  notify();
}

export function useAutoApproveWarningState(): AutoApproveWarningState {
  return useSyncExternalStore(
    subscribe,
    getAutoApproveWarningState,
    () => DEFAULT_UNLOADED_STATE,
  );
}

export function useAutoApproveWarning(): boolean {
  return useAutoApproveWarningState().enabled;
}
