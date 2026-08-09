import type { TaskStatus } from '@/types';

export function getTaskTitleStatusClass(status: TaskStatus): string | undefined {
  switch (status) {
    case 'completed':
      return 'text-muted-foreground';
    case 'cancelled':
      return 'text-muted-foreground line-through';
    case 'in_progress':
      return 'font-medium';
    default:
      return undefined;
  }
}
