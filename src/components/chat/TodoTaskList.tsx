'use client';

import { CheckCircle, Circle, SpinnerGap, XCircle } from '@/components/ui/icon';
import { getTaskTitleStatusClass } from '@/lib/task-status-style';
import { cn } from '@/lib/utils';
import type { TaskItem } from '@/types';

export function TodoTaskList({ tasks, className }: { tasks: TaskItem[]; className?: string }) {
  return (
    <div className={cn('max-h-[240px] overflow-y-auto px-1 pb-1', className)}>
      {tasks.map((task) => (
        <div key={task.id} className="flex items-start gap-2 px-1 py-0.5 text-[12px] font-mono leading-[20px]">
          <span className="mt-[3px]"><TodoStatusIcon status={task.status} /></span>
          <span className={cn('flex-1 break-words', getTaskTitleStatusClass(task.status))}>{task.title}</span>
        </div>
      ))}
    </div>
  );
}

function TodoStatusIcon({ status }: { status: TaskItem['status'] }) {
  switch (status) {
    case 'in_progress':
      return <SpinnerGap size={13} weight="bold" className="shrink-0 animate-spin text-muted-foreground" />;
    case 'completed':
      return <CheckCircle size={13} weight="fill" className="shrink-0 text-muted-foreground" />;
    case 'cancelled':
      return <XCircle size={13} weight="fill" className="shrink-0 text-muted-foreground" />;
    default:
      return <Circle size={13} weight="regular" className="shrink-0 text-muted-foreground" />;
  }
}
