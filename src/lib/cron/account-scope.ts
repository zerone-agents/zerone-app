import type { CronTask } from '@zerone-agent/agent-sdk';
import { filterVisibleCronTasks, isCronTaskVisibleToAccount } from './account-visibility';
import { getCronService } from './cron-service';
import { currentOwnerAccountId } from './owner-context';
import { encodeCronAccountHeader, CRON_ACCOUNT_KEY_HEADER } from './account-visibility';

export interface VisibleCronTasksSnapshot {
  tasks: CronTask[];
  accountKey: string | null;
}

export interface VisibleCronTaskSnapshot {
  task: CronTask | null;
  accountKey: string | null;
}

export function cronAccountResponseHeaders(accountKey: string | null): Record<string, string> {
  return {
    [CRON_ACCOUNT_KEY_HEADER]: encodeCronAccountHeader(accountKey),
    'Cache-Control': 'no-store',
  };
}

/** Captures the trusted account used for this evaluation together with the filtered rows. */
export async function listVisibleCronTasksSnapshot(): Promise<VisibleCronTasksSnapshot> {
  const tasks = await getCronService().listTasks();
  const accountKey = currentOwnerAccountId();
  return { tasks: filterVisibleCronTasks(tasks, accountKey), accountKey };
}

export async function listVisibleCronTasks(): Promise<CronTask[]> {
  return (await listVisibleCronTasksSnapshot()).tasks;
}

export async function getVisibleCronTaskSnapshot(taskId: string): Promise<VisibleCronTaskSnapshot> {
  const task = await getCronService().getTask(taskId);
  const accountKey = currentOwnerAccountId();
  if (!task || !isCronTaskVisibleToAccount(task, accountKey)) {
    return { task: null, accountKey };
  }
  return { task, accountKey };
}

export async function getVisibleCronTask(taskId: string): Promise<CronTask | null> {
  return (await getVisibleCronTaskSnapshot(taskId)).task;
}

export function isCurrentAccountCronTask(task: unknown): boolean {
  return isCronTaskVisibleToAccount(task, currentOwnerAccountId());
}
