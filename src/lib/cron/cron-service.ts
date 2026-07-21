import type { CronTask } from '@zerone-agent/open-agent-sdk';
import {
  getCronExecutions,
  getCronExecutionsCount,
} from '@/lib/db';
import type { CreateCronTaskParams, CronExecution } from '@/types';
import { broadcastCronTaskChanged } from '@/lib/ws-server';
import { CronRuntime, getCronRuntime } from './cron-runtime';

const GLOBAL_KEY = '__zerone_cron_service__' as const;

type CronGlobal = typeof globalThis & {
  __zerone_cron_service__?: CronService;
};

export class CronService {
  constructor(private readonly runtime: CronRuntime = getCronRuntime()) {}

  async createTask(task: CreateCronTaskParams): Promise<string> {
    await this.runtime.start();
    const id = await this.runtime.storage.add(task);
    await this.runtime.wake(id);
    await this.publishTaskChanged(id);
    return id;
  }

  async deleteTask(id: string): Promise<void> {
    await this.runtime.start();
    const task = (await this.runtime.storage.load()).find((candidate) => candidate.id === id);
    await this.runtime.storage.remove([id]);
    if (task) broadcastCronTaskChanged({ ...task, nextRunAt: null });
  }

  async toggleTask(id: string, enabled: boolean): Promise<void> {
    await this.runtime.start();
    await this.runtime.storage.setEnabled(id, enabled);
    await this.runtime.wake(id);
    await this.publishTaskChanged(id);
  }

  async listTasks(): Promise<CronTask[]> {
    await this.runtime.start();
    return this.runtime.storage.load();
  }

  async fireNow(taskId: string): Promise<string> {
    await this.runtime.start();
    const tasks = await this.runtime.storage.load();
    const task = tasks.find((candidate) => candidate.id === taskId);
    if (!task) throw new Error(`Task ${taskId} not found`);

    const result = await this.runtime.submit(task, Date.now());
    return result.executionId;
  }

  async updateTask(id: string, updates: {
    name?: string;
    prompt?: string;
    cron?: string;
    agentId?: string;
    recurring?: boolean;
    model?: string;
    modelSelectionId?: string;
    providerId?: string;
  }): Promise<void> {
    await this.runtime.start();
    await this.runtime.storage.update(id, updates);
    await this.runtime.wake(id);
    await this.publishTaskChanged(id);
  }

  getExecutions(cronTaskId: string, limit = 20, offset = 0, unreadOnly = false, date?: string): { executions: CronExecution[]; total: number } {
    return {
      executions: getCronExecutions(cronTaskId, limit, offset, unreadOnly, date),
      total: getCronExecutionsCount(cronTaskId, unreadOnly, date),
    };
  }

  start(): Promise<void> {
    return this.runtime.start();
  }

  stop(options: { drainMs?: number } = {}): Promise<void> {
    return this.runtime.stop(options);
  }

  private async publishTaskChanged(id: string): Promise<void> {
    const task = (await this.runtime.storage.load()).find((candidate) => candidate.id === id);
    if (task) broadcastCronTaskChanged(task);
  }
}

export function getCronService(): CronService {
  const cronGlobal = globalThis as CronGlobal;
  if (!cronGlobal[GLOBAL_KEY]) {
    cronGlobal[GLOBAL_KEY] = new CronService(getCronRuntime());
  }
  return cronGlobal[GLOBAL_KEY];
}
