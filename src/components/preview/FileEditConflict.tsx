'use client';

import { useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { Button } from '@/components/ui/button';

export function FileEditConflict({ currentVersion, busy, onReload, onOverwrite }: {
  currentVersion: string | null;
  busy: boolean;
  onReload: () => Promise<void>;
  onOverwrite: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const run = (action: () => Promise<void>) => {
    setFailed(false);
    void action().catch(() => setFailed(true));
  };
  return (
    <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-status-warning/30 bg-status-warning/10 px-3 py-2 text-xs text-status-warning-foreground">
      <span className="grow">{t(currentVersion ? 'preview.conflictChanged' : 'preview.conflictDeleted')}</span>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => run(onReload)}>{t('preview.conflictReload')}</Button>
      {currentVersion && <Button variant="outline" size="sm" disabled={busy} onClick={() => run(onOverwrite)}>{t('preview.conflictOverwrite')}</Button>}
      {failed && <span className="w-full">{t('preview.conflictActionFailed')}</span>}
    </div>
  );
}
