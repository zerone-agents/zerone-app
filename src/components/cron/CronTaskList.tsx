'use client';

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
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {tasks.map((task) => (
        <CronTaskCard key={task.id} task={task} hasUnread={unreadTaskIds?.has(task.id)} onDelete={onDelete} onViewHistory={onViewHistory} onEdit={onEdit} onFireNow={onFireNow} onToggle={onToggle} />
      ))}
    </div>
  );
}
