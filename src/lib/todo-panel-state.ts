import type { TaskItem } from '@/types';

export const TODO_TURN_STARTED_EVENT = 'todo-turn-started';

export function shouldClearTodosOnNextTurn(tasks: Pick<TaskItem, 'status'>[]): boolean {
  return tasks.length > 0 && tasks.every((task) => task.status === 'completed');
}
