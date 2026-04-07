'use client';

import { useState, useRef, useEffect } from 'react';
import { useUpdater } from '@/hooks/useUpdater';
import { useTranslation } from '@/hooks/useTranslation';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';

export function UpdateNotification() {
  const { status, info, progress, downloadUpdate, quitAndInstall } = useUpdater();
  const { t } = useTranslation();
  const [deferred, setDeferred] = useState(false);
  const prevStatus = useRef(status);

  useEffect(() => {
    const wasChecking = prevStatus.current === 'checking';
    prevStatus.current = status;
    if (status === 'checking' && !wasChecking) {
      // Use microtask to defer state update outside effect
      queueMicrotask(() => setDeferred(false));
    }
  }, [status]);

  if (typeof window === 'undefined' || !window.electronAPI?.updater) {
    return null;
  }

  if (deferred) {
    return null;
  }

  if (status !== 'available' && status !== 'downloading' && status !== 'downloaded') {
    return null;
  }

  return (
    <div className="fixed bottom-4 right-4 z-50 max-w-sm rounded-lg border border-border bg-card p-4 shadow-lg">
      {status === 'available' && (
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
      {status === 'downloading' && (
        <>
          <p className="text-sm font-medium mb-2">{t('update.downloading')}</p>
          <Progress value={progress?.percent ?? 0} className="mb-1" />
          <p className="text-xs text-muted-foreground text-right">
            {progress ? `${Math.round(progress.percent)}%` : ''}
          </p>
        </>
      )}
      {status === 'downloaded' && (
        <>
          <p className="text-sm font-medium mb-3">
            {t('update.readyToInstall', { version: info?.version || '' })}
          </p>
          <div className="flex gap-2">
            <Button size="sm" onClick={quitAndInstall}>
              {t('update.restartNow')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setDeferred(true)}>
              {t('update.later')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
