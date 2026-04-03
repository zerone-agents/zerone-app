'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import type { UpdateStatusEvent } from '../types/electron';

type UpdaterStatus = UpdateStatusEvent['status'];

interface UseUpdaterReturn {
  status: UpdaterStatus | 'idle';
  info: UpdateStatusEvent['info'];
  progress: UpdateStatusEvent['progress'];
  error: string | undefined;
  checkForUpdates: () => Promise<void>;
  downloadUpdate: () => Promise<void>;
  quitAndInstall: () => Promise<void>;
}

export function useUpdater(): UseUpdaterReturn {
  const [status, setStatus] = useState<UpdaterStatus | 'idle'>('idle');
  const [info, setInfo] = useState<UpdateStatusEvent['info']>(undefined);
  const [progress, setProgress] = useState<UpdateStatusEvent['progress']>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const notifiedVersions = useRef<Set<string>>(new Set());
  const autoChecked = useRef(false);

  useEffect(() => {
    const api = window.electronAPI?.updater;
    if (!api) return;

    const unsubscribe = api.onStatus((event: UpdateStatusEvent) => {
      setStatus(event.status);
      setInfo(event.info);
      setProgress(event.progress);
      setError(event.error);
    });

    if (!autoChecked.current) {
      autoChecked.current = true;
      api.checkForUpdates().catch(() => {});
    }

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

  return { status, info, progress, error, checkForUpdates, downloadUpdate, quitAndInstall };
}