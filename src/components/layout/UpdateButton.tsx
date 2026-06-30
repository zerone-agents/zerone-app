'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useUpdater } from '@/hooks/useUpdater';
import { useTranslation } from '@/hooks/useTranslation';

export function UpdateButton() {
  const { status, info, quitAndInstall } = useUpdater();
  const { t } = useTranslation();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [restarting, setRestarting] = useState(false);

  const handleConfirm = async () => {
    setRestarting(true);
    try {
      await quitAndInstall();
    } catch {
      setRestarting(false);
      setConfirmOpen(false);
    }
  };

  if (status !== 'downloaded') return null;

  return (
    <>
      <Button
        variant="default"
        size="sm"
        className="absolute top-3 right-2 z-30 h-5 px-2 text-xs"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        onClick={() => setConfirmOpen(true)}
      >
        {t('update.apply')}
      </Button>
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('update.confirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('update.confirmDesc', { version: info?.version || '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={restarting}>
              {t('common.cancel')}
            </AlertDialogCancel>
            <AlertDialogAction onClick={handleConfirm} disabled={restarting}>
              {restarting ? '…' : t('update.apply')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
