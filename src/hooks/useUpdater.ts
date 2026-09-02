'use client';

import { useState, useEffect, useCallback } from 'react';
import type { UpdateStatusEvent } from '../types/electron';

type UpdaterStatus = UpdateStatusEvent['status'];

interface UseUpdaterReturn {
  enabled: boolean;
  status: UpdaterStatus | 'idle';
  info: UpdateStatusEvent['info'];
  progress: UpdateStatusEvent['progress'];
  error: string | undefined;
  lastCheckTime: number | null;
  checkForUpdates: () => Promise<void>;
  downloadUpdate: () => Promise<void>;
  quitAndInstall: () => Promise<void>;
}

export function useUpdater(): UseUpdaterReturn {
  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState<UpdaterStatus | 'idle'>('idle');
  const [info, setInfo] = useState<UpdateStatusEvent['info']>(undefined);
  const [progress, setProgress] = useState<UpdateStatusEvent['progress']>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [lastCheckTime, setLastCheckTime] = useState<number | null>(null);

  useEffect(() => {
    const api = window.electronAPI?.updater;
    if (!api) return;

    api.isEnabled()
      .then(setEnabled)
      .catch((err) => {
        console.error('[useUpdater] Failed to get capability:', err);
      });

    // Get current status on mount — skip stale error state
    api.getStatus()
      .then((status: UpdateStatusEvent) => {
        if (status.status !== 'error') {
          setStatus(status.status);
          setInfo(status.info);
          setProgress(status.progress);
        }
        if (status.lastCheckTime !== undefined) {
          setLastCheckTime(status.lastCheckTime);
        }
      })
      .catch((err) => {
        console.error('[useUpdater] Failed to get status:', err);
      });

    // Listen for status updates
    const unsubscribe = api.onStatus((event: UpdateStatusEvent) => {
      setStatus(event.status);
      setInfo(event.info);
      setProgress(event.progress);
      setError(event.error);
      if (event.lastCheckTime !== undefined) {
        setLastCheckTime(event.lastCheckTime);
      }
    });

    return unsubscribe;
  }, []);

  const checkForUpdates = useCallback(async () => {
    const api = window.electronAPI?.updater;
    if (!api) return;
    try {
      await api.checkForUpdates();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const downloadUpdate = useCallback(async () => {
    const api = window.electronAPI?.updater;
    if (!api) return;
    try {
      await api.downloadUpdate();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const quitAndInstall = useCallback(async () => {
    const api = window.electronAPI?.updater;
    if (!api) return;
    await api.quitAndInstall();
  }, []);

  return { enabled, status, info, progress, error, lastCheckTime, checkForUpdates, downloadUpdate, quitAndInstall };
}
