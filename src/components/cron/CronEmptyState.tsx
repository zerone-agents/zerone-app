'use client';

import { Clock, Plus } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/hooks/useTranslation';

interface CronEmptyStateProps {
  onCreateClick: () => void;
}

export function CronEmptyState({ onCreateClick }: CronEmptyStateProps) {
  const { t } = useTranslation();

  return (
    <div className="flex flex-1 flex-col items-center justify-center py-12 text-muted-foreground">
      <Clock size={40} className="mb-3 opacity-50" />
      <p className="text-sm">
        {t('cron.emptyTitle')}
      </p>
      <p className="text-xs mt-1 max-w-[220px] text-center">
        {t('cron.emptyHint')}
      </p>
      <Button
        variant="outline"
        size="sm"
        className="mt-4"
        onClick={onCreateClick}
      >
        <Plus size={14} />
        {t('cron.createTask')}
      </Button>
    </div>
  );
}
