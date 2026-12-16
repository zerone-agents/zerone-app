'use client';

import { useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { Button } from '@/components/ui/button';

export function FileEditConflict({ currentVersion, unavailable = currentVersion === null, canOverwrite = !unavailable, busy, onReload, onOverwrite }: {
  currentVersion: string | null;
  unavailable?: boolean;
  canOverwrite?: boolean;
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
      <span className="grow">{t(unavailable ? 'preview.conflictDeleted' : 'preview.conflictChanged')}</span>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => run(onReload)}>{t('preview.conflictReload')}</Button>
      {canOverwrite && <Button variant="outline" size="sm" disabled={busy} onClick={() => run(onOverwrite)}>{t('preview.conflictOverwrite')}</Button>}
      {failed && <span className="w-full">{t('preview.conflictActionFailed')}</span>}
    </div>
  );
}
