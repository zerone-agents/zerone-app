import type { CronTask } from '@zerone-agent/agent-sdk';
import {
  getCronExecution,
  recoverInterruptedCronExecutions,
  setCronTaskValidationError,
} from '@/lib/db';
import { parseCronExpression } from '@/lib/cron-parser';
import { CronExecutionCoordinator } from './execution-coordinator';
import type {
  CronExecutionEvent,
  CronExecutionResult,
  CronHeadlessExecutor,
} from './execution-coordinator';
import { executeHeadless } from './headless-executor';
import { CronScheduler } from './cron-scheduler';
import { SqliteCronStorage } from './cron-storage';
import { OwnerCronController, type OwnerCronExecutor, type OwnerCronControllerOptions } from './owner-cron-controller';
import { registerOwnerCronWakeHandler, unregisterOwnerCronWakeHandler } from './owner-wake';
import {
  broadcastCronExecutionChanged,
  broadcastCronTaskChanged,
} from '@/lib/ws-server';

const GLOBAL_KEY = '__zerone_cron_runtime__' as const;
const DEFAULT_DRAIN_MS = 5_000;

export function validateCronTaskSchedule(cron: string): string | null {
  if (parseCronExpression(cron)) return null;
  return `Invalid cron expression: "${cron}". Must be a valid 5-field cron.`;
}

type CronGlobal = typeof globalThis & {
  __zerone_cron_runtime__?: CronRuntime;
};

export type CronRuntimeOptions = {
  executor?: CronHeadlessExecutor;
  ownerExecutor?: OwnerCronExecutor;
  ownerTimeoutMs?: number;
  isOwnerSessionBusy?: OwnerCronControllerOptions['isSessionBusy'];
  publish?: (event: CronExecutionEvent) => void;
  publishTask?: (task: RuntimeCronTask) => void;
};

type RuntimeCronTask = CronTask & { nextRunAt?: number | null };

export class CronRuntime {
  readonly storage: SqliteCronStorage;
  private readonly executor: CronHeadlessExecutor;
  private readonly options: CronRuntimeOptions;
  private ownerController: OwnerCronController | null = null;
  private readonly publish: (event: CronExecutionEvent) => void;
  private readonly publishTask: (task: RuntimeCronTask) => void;
  private scheduler: CronScheduler | null = null;
  private coordinator: CronExecutionCoordinator | null = null;
  private startPromise: Promise<void> | null = null;
  private stopPromise: Promise<void> | null = null;
  private started = false;
  private closing = false;
  private publishEvents = false;
  private ownerWakeHandler: (() => void | Promise<void>) | null = null;

  constructor(options: CronRuntimeOptions = {}) {
    this.options = options;
    this.storage = new SqliteCronStorage();
    this.executor = options.executor ?? executeHeadless;
    this.publish = options.publish ?? ((event) => {
      const execution = getCronExecution(event.executionId);
      if (execution) {
        broadcastCronExecutionChanged({ ...execution, name: event.name });
      }
    });
    this.publishTask = options.publishTask ?? broadcastCronTaskChanged;
  }

  start(): Promise<void> {
    if (this.closing) {
      return Promise.reject(new Error('Cron runtime is shutting down'));
    }
    if (this.stopPromise) {
      return Promise.reject(new Error('Cron runtime is shutting down'));
    }
    if (this.startPromise) return this.startPromise;

    this.started = true;
    this.publishEvents = true;
    this.startPromise = this.initialize().catch((error) => {
      this.started = false;
      this.publishEvents = false;
      this.startPromise = null;
      throw error;
    });
    return this.startPromise;
  }

  isStarted(): boolean {
    return this.started;
  }

  wake(taskId?: string): void | Promise<void> {
    return this.scheduler?.wake(taskId);
  }

  getOwnerController(): OwnerCronController | null {
    return this.ownerController;
  }

  wakeOwnerTasks(): void {
    void this.ownerController?.pump();
  }

  cancelExecution(executionId: string, opts: { claimEpoch?: number; generationId?: string; reason?: string } = {}) {
    return this.ownerController?.cancelExecution(executionId, opts)
      ?? { cancelled: false };
  }

  async suspendForSystemSleep(): Promise<void> {
    await this.scheduler?.suspendForSystemSleep();
    await this.coordinator?.interruptForSystemSleep();
  }

  async resumeFromSystemSleep(): Promise<void> {
    await this.scheduler?.resumeFromSystemSleep();
  }

  private publishTaskChanged(task: RuntimeCronTask): void {
    if (this.publishEvents) this.publishTask(task);
  }

  async submit(task: CronTask, scheduledFireTime: number): Promise<CronExecutionResult> {
    if (this.closing) {
      throw new Error('Cron runtime is shutting down');
    }
    await this.start();
    if (this.closing) {
      throw new Error('Cron runtime is shutting down');
    }
    if (this.ownerController && this.isOwnerTask(task)) {
      const execution = await this.enqueue(task, scheduledFireTime);
      return { executionId: execution.id, status: execution.status };
    }
    if (!this.coordinator) {
      throw new Error('Cron runtime failed to initialize its execution coordinator');
    }
    return this.coordinator.submit(task, scheduledFireTime);
  }

  async enqueue(task: CronTask, scheduledFireTime: number) {
    if (this.closing) throw new Error('Cron runtime is shutting down');
    await this.start();
    if (this.closing) throw new Error('Cron runtime is shutting down');
    if (this.ownerController && this.isOwnerTask(task)) {
      const submitted = this.ownerController.submitManual(task.id);
      if (!submitted) throw new Error('Owning session is paused or unavailable for Cron execution');
      await this.ownerController.pump();
      const execution = getCronExecution(submitted.executionId);
      if (!execution) throw new Error('Failed to persist owner Cron execution');
      return execution;
    }
    if (!this.coordinator) throw new Error('Cron runtime is shutting down');
    return this.coordinator.enqueue(task, scheduledFireTime, 'manual');
  }

  async waitForExecution(executionId: string): Promise<void> {
    const row = this.ownerController?.getExecution(executionId);
    if (this.ownerController && row?.window_state) {
      await this.ownerController.waitForExecution(executionId);
      return;
    }
    await this.coordinator?.waitForExecution(executionId);
  }

  async stop(options: { drainMs?: number } = {}): Promise<void> {
    if (this.stopPromise) return this.stopPromise;

    this.closing = true;
    const starting = this.startPromise;
    if (!this.started && !starting) return;

    this.started = false;
    const stopping = this.finishStop(starting, options.drainMs ?? DEFAULT_DRAIN_MS);
    this.stopPromise = stopping.finally(() => {
      this.stopPromise = null;
    });
    return this.stopPromise;
  }

  private async finishStop(starting: Promise<void> | null, drainMs: number): Promise<void> {
    try {
      await starting;
    } catch {
      return;
    }

    const wakeHandler = this.ownerWakeHandler;
    this.ownerWakeHandler = null;
    if (wakeHandler) unregisterOwnerCronWakeHandler(wakeHandler);
    await this.scheduler?.stop();
    await this.ownerController?.stop(drainMs);
    await this.coordinator?.stop({ drainMs });
    this.publishEvents = false;
    this.scheduler = null;
    this.ownerController = null;
    this.coordinator = null;
    this.startPromise = null;
  }

  private isOwnerTask(task: CronTask): boolean {
    return Boolean((task as { ownerSessionId?: string | null }).ownerSessionId);
  }

  private async initialize(): Promise<void> {
    recoverInterruptedCronExecutions();
    const tasks = await this.storage.load();
    await this.validateTasks(tasks);

    const ownerController = new OwnerCronController({
      ownerExecutor: this.options.ownerExecutor,
      timeoutMs: this.options.ownerTimeoutMs,
      isSessionBusy: this.options.isOwnerSessionBusy,
    });
    this.ownerController = ownerController;
    const wakeHandler = () => ownerController.pump();
    this.ownerWakeHandler = wakeHandler;
    registerOwnerCronWakeHandler(wakeHandler);
    try {
      await ownerController.recoverOwnedWindows();

      const coordinator = new CronExecutionCoordinator({
        executor: this.executor,
        publish: (event) => {
          if (this.publishEvents) this.publish(event);
        },
      });
      const scheduler = new CronScheduler({
        storage: this.storage,
        onDue: async (task, scheduledFireTime) => {
          if (ownerController && this.isOwnerTask(task)) {
            ownerController.recordDue(task, scheduledFireTime);
            await ownerController.pump();
            return;
          }
          await coordinator.submit(task, scheduledFireTime);
        },
        onTaskChanged: (task) => this.publishTaskChanged(task),
        refreshTasks: (tasks) => {
          const reasons = ownerController.refreshTaskPauseReasons();
          return tasks.map((task) => {
            const reason = reasons.get(task.id);
            return reason !== undefined || (task as { ownerPauseReason?: string | null }).ownerPauseReason !== undefined
              ? ({ ...task, ownerPauseReason: reason ?? null } as CronTask)
              : task;
          });
        },
      });

      this.coordinator = coordinator;
      this.scheduler = scheduler;
      await scheduler.start();
    } catch (error) {
      unregisterOwnerCronWakeHandler(wakeHandler);
      if (this.ownerWakeHandler === wakeHandler) this.ownerWakeHandler = null;
      throw error;
    }
  }

  private async validateTasks(tasks: CronTask[]): Promise<void> {
    for (const task of tasks) {
      const validationError = validateCronTaskSchedule(task.cron);

      if (validationError) {
        await this.storage.setEnabled(task.id, false);
      }
      setCronTaskValidationError(task.id, validationError);
    }
  }
}

export function getCronRuntime(): CronRuntime {
  const cronGlobal = globalThis as CronGlobal;
  if (!cronGlobal[GLOBAL_KEY]) {
    cronGlobal[GLOBAL_KEY] = new CronRuntime();
  }
  return cronGlobal[GLOBAL_KEY];
}
