'use client';

import { useState, useRef, useEffect } from 'react';
import { useUpdater } from '@/hooks/useUpdater';
import { useTranslation } from '@/hooks/useTranslation';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';

export function UpdateNotification() {
  const { status, info, progress, error, downloadUpdate, quitAndInstall } = useUpdater();
  const { t } = useTranslation();
  const [deferred, setDeferred] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const prevStatus = useRef(status);

  useEffect(() => {
    const wasChecking = prevStatus.current === 'checking';
    prevStatus.current = status;
    if (status === 'checking' && !wasChecking) {
      queueMicrotask(() => setDeferred(false));
    }
  }, [status]);

  if (typeof window === 'undefined' || !window.electronAPI?.updater) {
    return null;
  }

  if (deferred) {
    return null;
  }

  if (status !== 'available' && status !== 'downloading' && status !== 'downloaded' && status !== 'error' && !restarting) {
    return null;
  }

  const showDownloaded = restarting || status === 'downloaded';

  const handleRestart = async () => {
    setRestarting(true);
    try {
      await quitAndInstall();
    } catch {
      setRestarting(false);
    }
  };

  return (
    <div className="fixed bottom-4 right-4 z-50 w-[340px] rounded-lg border border-border bg-card p-4 shadow-lg">
      {!showDownloaded && status === 'available' && (
        <>
          <p className="text-sm font-medium mb-1">{t('update.newVersionAvailable')}</p>
          <p className="text-xs text-muted-foreground mb-3">
            {t('update.availableAnnouncement', { version: info?.version || '' })}
          </p>
          <div className="flex gap-2">
            <Button size="sm" onClick={downloadUpdate}>
              {t('update.installUpdate')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setDeferred(true)}>
              {t('update.later')}
            </Button>
          </div>
        </>
      )}
      {!showDownloaded && status === 'downloading' && (
        <>
          <p className="text-sm font-medium mb-2">{t('update.downloading')}</p>
          <Progress value={progress?.percent ?? 0} className="mb-1" />
          <p className="text-xs text-muted-foreground text-right">
            {progress ? `${Math.round(progress.percent)}%` : ''}
          </p>
        </>
      )}
      {showDownloaded && (
        <>
          <p className="text-sm font-medium mb-3">
            {t('update.readyToInstall', { version: info?.version || '' })}
          </p>
          <div className="flex gap-2">
            <Button size="sm" onClick={handleRestart} disabled={restarting}>
              {restarting ? '...' : t('update.restartNow')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setDeferred(true)}>
              {t('update.later')}
            </Button>
          </div>
        </>
      )}
      {status === 'error' && (
        <>
          <p className="text-sm font-medium mb-1 text-destructive">{t('update.updateFailed')}</p>
          <p className="text-xs text-muted-foreground mb-3">{error}</p>
          <Button variant="ghost" size="sm" onClick={() => setDeferred(true)}>
            {t('update.later')}
          </Button>
        </>
      )}
    </div>
  );
}
