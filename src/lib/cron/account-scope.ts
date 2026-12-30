import type { CronTask } from '@zerone-agent/agent-sdk';
import { filterVisibleCronTasks, isCronTaskVisibleToAccount } from './account-visibility';
import { getCronService } from './cron-service';
import { currentOwnerAccountId } from './owner-context';

export async function listVisibleCronTasks(): Promise<CronTask[]> {
  const tasks = await getCronService().listTasks();
  return filterVisibleCronTasks(tasks, currentOwnerAccountId());
}

export async function getVisibleCronTask(taskId: string): Promise<CronTask | null> {
  const task = await getCronService().getTask(taskId);
  if (!task) return null;
  return isCurrentAccountCronTask(task) ? task : null;
}

export function isCurrentAccountCronTask(task: unknown): boolean {
  return isCronTaskVisibleToAccount(task, currentOwnerAccountId());
}
