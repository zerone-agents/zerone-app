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
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center">
      <Clock size={32} className="text-muted-foreground/50" />
      <p className="text-sm font-medium text-muted-foreground">
        {t('cron.emptyTitle')}
      </p>
      <p className="max-w-[220px] text-xs leading-relaxed text-muted-foreground/70">
        {t('cron.emptyHint')}
      </p>
      <Button
        variant="outline"
        size="sm"
        className="mt-2"
        onClick={onCreateClick}
      >
        <Plus size={14} />
        {t('cron.createTask')}
      </Button>
    </div>
  );
}
