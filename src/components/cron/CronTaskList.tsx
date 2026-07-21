'use client';

import { useTranslation } from '@/hooks/useTranslation';
import { CronTaskCard } from './CronTaskCard';
import type { CronTask } from '@/types';

interface CronTaskListProps {
  tasks: CronTask[];
  onDelete: (id: string) => void;
  onViewHistory: (id: string) => void;
  onEdit: (id: string) => void;
  onFireNow: (id: string) => void;
  onToggle: (id: string, enabled: boolean) => void;
  unreadTaskIds?: Set<string>;
}

export function CronTaskList({ tasks, onDelete, onViewHistory, onEdit, onFireNow, onToggle, unreadTaskIds }: CronTaskListProps) {
  const { t } = useTranslation();

  const recurringTasks = tasks.filter((task) => task.recurring);
  const oneShotTasks = tasks.filter((task) => !task.recurring);

  return (
    <div className="flex flex-col gap-4">
      {recurringTasks.length > 0 && (
        <section>
          <span className="px-3 py-1 text-[10px] font-medium uppercase text-muted-foreground">
            {t('cron.recurringTasks')} ({recurringTasks.length})
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 mt-1">
            {recurringTasks.map((task) => (
              <CronTaskCard key={task.id} task={task} hasUnread={unreadTaskIds?.has(task.id)} onDelete={onDelete} onViewHistory={onViewHistory} onEdit={onEdit} onFireNow={onFireNow} onToggle={onToggle} />
            ))}
          </div>
        </section>
      )}

      {oneShotTasks.length > 0 && (
        <section>
          <span className="px-3 py-1 text-[10px] font-medium uppercase text-muted-foreground">
            {t('cron.oneShotTasks')} ({oneShotTasks.length})
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 mt-1">
            {oneShotTasks.map((task) => (
              <CronTaskCard key={task.id} task={task} hasUnread={unreadTaskIds?.has(task.id)} onDelete={onDelete} onViewHistory={onViewHistory} onEdit={onEdit} onFireNow={onFireNow} onToggle={onToggle} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
