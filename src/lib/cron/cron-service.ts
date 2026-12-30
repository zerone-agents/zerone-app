import type {
  CronExecution as SdkCronExecution,
  CronExecutionQuery,
  CronService as SdkCronService,
  CronTask,
  CronTaskChanges,
  CreateCronTaskInput,
} from '@zerone-agent/agent-sdk';
import {
  getCronExecution,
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
    this.runtime.wakeOwnerTasks();
    await this.publishTaskChanged(id);
  }

  cancelExecution(executionId: string, opts: { claimEpoch?: number; generationId?: string; reason?: string } = {}) {
    return this.runtime.cancelExecution(executionId, opts);
  }

  async listTasks(): Promise<CronTask[]> {
    await this.runtime.start();
    return this.runtime.storage.load();
  }

  async getTask(id: string): Promise<CronTask | null> {
    await this.runtime.start();
    return (await this.runtime.storage.load()).find((task) => task.id === id) ?? null;
  }

  async fireNow(taskId: string): Promise<string> {
    await this.runtime.start();
    const tasks = await this.runtime.storage.load();
    const task = tasks.find((candidate) => candidate.id === taskId);
    if (!task) throw new Error(`Task ${taskId} not found`);

    const result = await this.runtime.submit(task, Date.now());
    return result.executionId;
  }

  async enqueueNow(taskId: string): Promise<CronExecution> {
    const task = await this.getTask(taskId);
    if (!task) throw new Error(`Task ${taskId} not found`);
    return this.runtime.enqueue(task, Date.now());
  }

  async runNow(taskId: string): Promise<CronExecution> {
    const claimed = await this.enqueueNow(taskId);
    await this.runtime.waitForExecution(claimed.id);
    const execution = getCronExecution(claimed.id);
    if (!execution) throw new Error(`Cron execution ${claimed.id} was not persisted`);
    return execution;
  }

  async updateTask(id: string, updates: {
    name?: string;
    prompt?: string;
    cron?: string;
    agentId?: string;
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

function toSdkCronExecution(execution: CronExecution): SdkCronExecution {
  return {
    id: execution.id,
    cronTaskId: execution.cron_task_id,
    scheduledFireTime: execution.scheduled_fire_time ?? Date.parse(execution.started_at),
    trigger: execution.scheduled_fire_time === null ? 'manual' : 'scheduled',
    status: execution.status,
    startedAt: Date.parse(execution.started_at),
    completedAt: execution.completed_at ? Date.parse(execution.completed_at) : undefined,
    output: execution.output ?? undefined,
    error: execution.error ?? undefined,
  };
}

let sdkCronService: SdkCronService | null = null;

export function getSdkCronService(): SdkCronService {
  if (sdkCronService) return sdkCronService;

  const service = getCronService();
  sdkCronService = {
    start: () => service.start(),
    stop: (options) => service.stop(options),
    suspend: () => getCronRuntime().suspendForSystemSleep(),
    resume: () => getCronRuntime().resumeFromSystemSleep(),
    async create(input: CreateCronTaskInput) {
      const id = await service.createTask(input);
      const task = await service.getTask(id);
      if (!task) throw new Error(`Cron task ${id} was not persisted`);
      return task;
    },
    list: () => service.listTasks(),
    get: (taskId) => service.getTask(taskId),
    async update(taskId: string, changes: CronTaskChanges) {
      if (!(await service.getTask(taskId))) return null;
      await service.updateTask(taskId, changes);
      return service.getTask(taskId);
    },
    delete: (taskId) => service.deleteTask(taskId),
    async runNow(taskId) {
      return toSdkCronExecution(await service.runNow(taskId));
    },
    async enqueueNow(taskId) {
      return toSdkCronExecution(await service.enqueueNow(taskId));
    },
    async listExecutions(query: CronExecutionQuery = {}) {
      if (!query.cronTaskId) {
        throw new Error('cronTaskId is required by the Zerone App execution store');
      }
      return service
        .getExecutions(query.cronTaskId, query.limit, query.offset)
        .executions.map(toSdkCronExecution);
    },
    async getExecution(executionId) {
      const execution = getCronExecution(executionId);
      return execution ? toSdkCronExecution(execution) : null;
    },
  };
  return sdkCronService;
}

export function getCronService(): CronService {
  const cronGlobal = globalThis as CronGlobal;
  if (!cronGlobal[GLOBAL_KEY]) {
    cronGlobal[GLOBAL_KEY] = new CronService(getCronRuntime());
  }
  return cronGlobal[GLOBAL_KEY];
}
