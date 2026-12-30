'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Lightning } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';
import { cronClient, getCronClientErrorMessage } from '@/lib/cron-client';

interface CronTaskHistoryFireNowProps {
  taskId: string;
}

/**
 * History-page "Run Now" control. Failures stay visible on the page and are
 * translated with the same zh/en mapping used by the task list.
 */
export function CronTaskHistoryFireNow({ taskId }: CronTaskHistoryFireNowProps) {
  const { t } = useTranslation();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleFireNow = async () => {
    setErrorMessage(null);
    try {
      const result = await cronClient.fireNow(taskId);
      if (result && !result.success) {
        setErrorMessage(t('cron.errorRequestFailed'));
      }
    } catch (error) {
      setErrorMessage(getCronClientErrorMessage(error, t));
    }
  };

  return (
    <div className="ml-auto flex min-w-0 items-center gap-2">
      {errorMessage && (
        <p role="alert" className="max-w-[320px] truncate text-xs text-destructive">
          {errorMessage}
        </p>
      )}
      <Button
        type="button"
        size="sm"
        className="shrink-0 gap-1"
        onClick={() => { void handleFireNow(); }}
      >
        <Lightning size={16} />
        {t('cron.fireNow')}
      </Button>
    </div>
  );
}
