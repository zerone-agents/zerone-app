import {
  DEFAULT_CRON_JITTER_CONFIG,
  jitteredNextCronRunMs,
  oneShotJitteredNextCronRunMs,
} from '@zerone-agent/open-agent-sdk';
import type { CronTask } from '@zerone-agent/open-agent-sdk';
import {
  createExecutionIfNotExists,
  getCronExecutions,
  recoverStaleExecutions,
  updateCronExecution,
} from '@/lib/db';
import type { CreateCronTaskParams, CronExecution } from '@/types';
import { CronScheduler } from './cron-scheduler';
import { executeHeadless } from './headless-executor';
import { SqliteCronStorage } from './cron-storage';
import { sseEmitter } from './sse-emitter';

const GLOBAL_KEY = '__yione_cron_service__' as const;

type CronGlobal = typeof globalThis & {
  __yione_cron_service__?: CronService;
};

export class CronService {
  private readonly storage: SqliteCronStorage;
  private readonly scheduler: CronScheduler;

  constructor() {
    recoverStaleExecutions();
    this.storage = new SqliteCronStorage();
    this.scheduler = new CronScheduler({
      storage: this.storage,
      onFire: async (task) => {
        await this.handleFire(task);
      },
    });
    this.scheduler.start();
  }

  async createTask(task: CreateCronTaskParams): Promise<string> {
    const id = await this.storage.add(task);
    sseEmitter.broadcast('cron:tasks-changed', { action: 'created', id });
    return id;
  }

  async deleteTask(id: string): Promise<void> {
    await this.storage.remove([id]);
    sseEmitter.broadcast('cron:tasks-changed', { action: 'deleted', id });
  }

  async listTasks(): Promise<CronTask[]> {
    return this.storage.load();
  }

  getExecutions(cronTaskId: string, limit = 20, offset = 0): CronExecution[] {
    return getCronExecutions(cronTaskId, limit, offset);
  }

  start(): void {
    this.scheduler.start();
  }

  stop(): void {
    this.scheduler.stop();
  }

  private async handleFire(task: CronTask): Promise<void> {
    const scheduledFireTime = this.getScheduledFireTime(task);
    const executionId = createExecutionIfNotExists(
      task.id,
      task.prompt,
      scheduledFireTime
    );

    if (!executionId) {
      return;
    }

    sseEmitter.broadcast('cron:execution-updated', {
      cronTaskId: task.id,
      executionId,
      status: 'pending',
      scheduledFireTime,
    });

    void executeHeadless(task, executionId).catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[cron] Headless execution failed for task ${task.id}:`, error);
      updateCronExecution(executionId, {
        status: 'failed',
        error: message,
      });
      sseEmitter.broadcast('cron:execution-updated', {
        cronTaskId: task.id,
        executionId,
        status: 'failed',
        error: message,
        scheduledFireTime,
      });
    });
  }

  private getScheduledFireTime(task: CronTask): number {
    if (task.recurring) {
      return (
        jitteredNextCronRunMs(
          task.cron,
          task.lastFiredAt ?? task.createdAt,
          task.id,
          DEFAULT_CRON_JITTER_CONFIG
        ) ?? Date.now()
      );
    }

    return (
      oneShotJitteredNextCronRunMs(
        task.cron,
        task.createdAt,
        task.id,
        DEFAULT_CRON_JITTER_CONFIG
      ) ?? Date.now()
    );
  }
}

export function getCronService(): CronService {
  const globalCron = globalThis as CronGlobal;

  if (!globalCron[GLOBAL_KEY]) {
    globalCron[GLOBAL_KEY] = new CronService();
  }

  return globalCron[GLOBAL_KEY];
}
