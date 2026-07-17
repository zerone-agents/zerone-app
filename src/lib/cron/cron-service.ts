import {
  DEFAULT_CRON_JITTER_CONFIG,
  jitteredNextCronRunMs,
  oneShotJitteredNextCronRunMs,
} from '@zerone-agent/open-agent-sdk';
import type { CronTask } from '@zerone-agent/open-agent-sdk';
import {
  createCronExecution,
  createExecutionIfNotExists,
  getActiveCronExecutionTaskIds,
  getCronExecutions,
  getCronExecutionsCount,
  getStaleCronExecutions,
  recoverStaleExecutions,
  updateCronExecution,
} from '@/lib/db';
import type { CreateCronTaskParams, CronExecution } from '@/types';
import { CronScheduler } from './cron-scheduler';
import { executeHeadless } from './headless-executor';
import { SqliteCronStorage } from './cron-storage';
import { sseEmitter } from './sse-emitter';

const GLOBAL_KEY = '__zerone_cron_service__' as const;
const WATCHDOG_INTERVAL_MS = 60_000;
const EXECUTION_TIMEOUT_MS = 10 * 60_000;

type CronGlobal = typeof globalThis & {
  __zerone_cron_service__?: CronService;
};

export type CronHeadlessExecutor = (task: CronTask, executionId: string) => Promise<void>;

export class CronService {
  private readonly storage: SqliteCronStorage;
  private readonly scheduler: CronScheduler;
  private readonly headlessExecutor: CronHeadlessExecutor;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;

  constructor(headlessExecutor: CronHeadlessExecutor = executeHeadless) {
    recoverStaleExecutions();
    this.storage = new SqliteCronStorage();
    this.headlessExecutor = headlessExecutor;
    this.scheduler = new CronScheduler({
      storage: this.storage,
      onFire: async (task) => {
        await this.handleFire(task);
      },
      activeTaskIds: getActiveCronExecutionTaskIds,
    });
    this.scheduler.start();
    this.startWatchdog();
  }

  async createTask(task: CreateCronTaskParams): Promise<string> {
    const id = await this.storage.add(task);
    sseEmitter.broadcast('cron:tasks-changed', { action: 'created', id });
    this.scheduler.wake();
    return id;
  }

  async deleteTask(id: string): Promise<void> {
    await this.storage.remove([id]);
    sseEmitter.broadcast('cron:tasks-changed', { action: 'deleted', id });
  }

  // 这是服务层的实现，真正执行启用或禁用定时任务的逻辑，包括更新存储中的状态和通知前端任务列表发生了变化，如果是启用任务还会唤醒调度器以便它重新计算下次执行时间
  async toggleTask(id: string, enabled: boolean): Promise<void> {
    await this.storage.setEnabled(id, enabled);
    if (enabled) {
      this.scheduler.wake();
    }
  }

  async listTasks(): Promise<CronTask[]> {
    return this.storage.load();
  }

  async fireNow(taskId: string): Promise<string> {
    const tasks = await this.storage.load();
    const task = tasks.find(t => t.id === taskId);
    if (!task) {
      throw new Error(`Task ${taskId} not found`);
    }

    const executionId = createCronExecution(taskId, null, task.prompt);

    sseEmitter.broadcast('cron:execution-updated', {
      cronTaskId: taskId,
      executionId,
      status: 'pending',
      name: (task as { name?: string }).name || null,      prompt: task.prompt,
    });

    void this.headlessExecutor(task, executionId).catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[cron:fireNow] Execution failed for task ${taskId}:`, error);
      updateCronExecution(executionId, {
        status: 'failed',
        error: message,
      });
      sseEmitter.broadcast('cron:execution-updated', {
        cronTaskId: taskId,
        executionId,
        status: 'failed',
        error: message,
      });
    });

    return executionId;
  }

  async updateTask(id: string, updates: { name?: string; prompt?: string; cron?: string; agentId?: string; recurring?: boolean; model?: string; providerId?: string }): Promise<void> {
    await this.storage.update(id, updates);
    sseEmitter.broadcast('cron:tasks-changed', { action: 'updated', id });
  }

  getExecutions(cronTaskId: string, limit = 20, offset = 0): { executions: CronExecution[]; total: number } {
    const executions = getCronExecutions(cronTaskId, limit, offset);
    const total = getCronExecutionsCount(cronTaskId);
    return { executions, total };
  }

  start(): void {
    this.scheduler.start();
  }

  // 停止调度器和看门狗，通常在应用退出时调用以清理资源
  stop(): void {
    this.scheduler.stop();
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  // 启动看门狗定时器，定期检查并标记那些执行时间过长的任务为超时，防止它们一直处于运行状态
  private startWatchdog(): void {
    this.watchdogTimer = setInterval(() => {
      this.runWatchdog();
    }, WATCHDOG_INTERVAL_MS);
    this.watchdogTimer.unref?.();
  }

  // 看门狗的核心逻辑，获取所有过期的执行记录并将它们标记为超时，同时通过 SSE 通知前端这些执行状态的变化
  private runWatchdog(): void {
    const stale = getStaleCronExecutions(EXECUTION_TIMEOUT_MS);
    for (const exec of stale) {
      updateCronExecution(exec.id, {
        status: 'timeout',
        error: `Execution timed out after ${EXECUTION_TIMEOUT_MS / 60_000} minutes`,
      });
      // 通知前端这个执行已经超时，前端可以根据这个事件更新 UI 或者进行其他处理
      sseEmitter.broadcast('cron:execution-updated', {
        cronTaskId: exec.cron_task_id,
        executionId: exec.id,
        status: 'timeout',
        error: 'Execution timed out',
      });
    }
    if (stale.length > 0) {
      console.warn(`[cron:watchdog] Marked ${stale.length} stale execution(s) as timed out`);
    }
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
      name: (task as { name?: string }).name || null,      prompt: task.prompt,
    });

    void this.headlessExecutor(task, executionId).catch((error) => {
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
