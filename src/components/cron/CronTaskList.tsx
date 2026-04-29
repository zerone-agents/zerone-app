'use client';

import { useTranslation } from '@/hooks/useTranslation';
import { CronTaskCard } from './CronTaskCard';
import type { CronTask } from '@/types';

interface CronTaskListProps {
  tasks: CronTask[];
  onDelete: (id: string) => void;
  onViewHistory: (id: string) => void;
  onFireNow: (id: string) => void;
}

export function CronTaskList({ tasks, onDelete, onViewHistory, onFireNow }: CronTaskListProps) {
  const { t } = useTranslation();

  const recurringTasks = tasks.filter((task) => task.recurring);
  const oneShotTasks = tasks.filter((task) => !task.recurring);

  return (
    <div className="flex flex-col gap-4 px-3 py-2">
      {/* Recurring section */}
      {recurringTasks.length > 0 && (
        <section>
          <h3 className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            {t('cron.recurringTasks')}
          </h3>
          <div className="flex flex-col gap-2">
            {recurringTasks.map((task) => (
              <CronTaskCard key={task.id} task={task} onDelete={onDelete} onViewHistory={onViewHistory} onFireNow={onFireNow} />
            ))}
          </div>
        </section>
      )}

      {/* One-shot section */}
      {oneShotTasks.length > 0 && (
        <section>
          <h3 className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            {t('cron.oneShotTasks')}
          </h3>
          <div className="flex flex-col gap-2">
            {oneShotTasks.map((task) => (
              <CronTaskCard key={task.id} task={task} onDelete={onDelete} onViewHistory={onViewHistory} onFireNow={onFireNow} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
