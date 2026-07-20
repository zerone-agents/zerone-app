import {
  DEFAULT_CRON_JITTER_CONFIG,
  isRecurringTaskAged,
  jitteredNextCronRunMs,
  oneShotJitteredNextCronRunMs,
} from '@zerone-agent/open-agent-sdk';
import type { CronStorage, CronTask } from '@zerone-agent/open-agent-sdk';

const CHECK_INTERVAL_MS = 30_000;

export type CronSchedulerOptions = {
  storage: CronStorage;
  onDue: (task: CronTask, scheduledFireTime: number) => Promise<void>;
};

export class CronScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private checking = false;
  private readonly nextFireAt = new Map<string, number>();
  private readonly inFlight = new Set<string>();

  constructor(private readonly options: CronSchedulerOptions) {}

  start(): void {
    if (!this.stopped) return;

    this.stopped = false;

    console.log('[cron] CronScheduler started');
    void this.check().finally(() => this.scheduleNextCheck());
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.nextFireAt.clear();
    this.inFlight.clear();
    console.log('[cron] CronScheduler stopped');
  }

  // 外部调用此方法可以触发立即检查和执行任务，适用于在任务被修改或新任务被添加时希望立即生效的场景
  wake(): void {
    if (this.stopped) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.checking) return;
    void this.check().finally(() => this.scheduleNextCheck());
  }

  // 计算下一次检查的时间，确保在所有任务的下次触发时间和固定检查间隔之间选择较早的一个，不超过 CHECK_INTERVAL_MS
  private scheduleNextCheck(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);

    const now = Date.now();
    let minNext = now + CHECK_INTERVAL_MS;

    for (const next of this.nextFireAt.values()) {
      if (next < minNext) minNext = next;
    }

    const delay = Math.max(1_000, Math.min(minNext - now, CHECK_INTERVAL_MS));
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.check().finally(() => this.scheduleNextCheck());
    }, delay);
    this.timer.unref?.();
  }

  private async check(): Promise<void> {
    if (this.stopped || this.checking) return;

    this.checking = true;
    try {
      const tasks = await this.options.storage.load();
      if (this.stopped) return;

      const now = Date.now();
      const seen = new Set<string>();

      const results = await Promise.allSettled(
        tasks.map(async (task) => {
          seen.add(task.id);
          await this.process(task, now);
        })
      );
      for (const [i, result] of results.entries()) {
        if (result.status === 'rejected') {
          console.error('[cron] Scheduler: process failed for task', tasks[i].id, result.reason);
        }
      }

      if (seen.size === 0) {
        this.nextFireAt.clear();
        return;
      }

      for (const id of this.nextFireAt.keys()) {
        if (!seen.has(id)) {
          this.nextFireAt.delete(id);
        }
      }
    } finally {
      this.checking = false;
    }
  }

  // 这个函数在服务层
  private async process(task: CronTask, now: number): Promise<void> {
    if (this.inFlight.has(task.id)) return;
    // 这是为了确保如果任务被禁用后不会被调度器执行，即使它的下次触发时间已经到了，也会直接跳过执行逻辑，并且从 nextFireAt 中移除这个任务的记录，避免不必要的检查和资源占用。
    if ((task as CronTask & { enabled?: boolean }).enabled === false) {
      this.nextFireAt.delete(task.id);
      return;
    }

    let next = this.nextFireAt.get(task.id);
    if (next === undefined) {
      next = this.computeNextFireAt(task);
      this.nextFireAt.set(task.id, next);
    }

    if (now < next) return;

    this.inFlight.add(task.id);
    console.log('[cron] Scheduler: firing task', task.id, `(${task.cron})`);
    try {
      const scheduledFireTime = next;
      await this.options.onDue(task, scheduledFireTime);

      const aged = isRecurringTaskAged(
        task,
        now,
        DEFAULT_CRON_JITTER_CONFIG.recurringMaxAgeMs
      );

      if (task.recurring && !aged) {
        const newNext =
          jitteredNextCronRunMs(
            task.cron,
            now,
            task.id,
            DEFAULT_CRON_JITTER_CONFIG
          ) ?? Infinity;
        this.nextFireAt.set(task.id, newNext);
        await this.options.storage.markFired([task.id], now);
        console.log('[cron] Scheduler: rescheduling recurring task', task.id);
      } else if (task.cron === '@once') {
        this.nextFireAt.delete(task.id);
        await this.options.storage.markFired([task.id], now);
        console.log('[cron] Scheduler: @once task executed, keeping for display', task.id);
      } else {
        this.nextFireAt.delete(task.id);
        await this.options.storage.remove([task.id]);
        console.log('[cron] Scheduler: removing expired task', task.id);
      }
    } catch (error) {
      console.error('[cron] Scheduler: submission failed for task', task.id, error);
      this.nextFireAt.set(task.id, now + 30_000);
    } finally {
      this.inFlight.delete(task.id);
    }
  }

  private computeNextFireAt(task: CronTask): number {
    if (task.recurring) {
      const next =
        jitteredNextCronRunMs(
          task.cron,
          task.lastFiredAt ?? task.createdAt,
          task.id,
          DEFAULT_CRON_JITTER_CONFIG
        ) ?? Infinity;
      if (next === Infinity) {
        console.error(
          '[cron] Scheduler: invalid or unsupported cron expression for task',
          task.id,
          task.cron
        );
      }
      return next;
    }

    if (task.cron === '@once') {
      if (task.lastFiredAt) return Infinity;
      return task.createdAt;
    }

    const next =
      oneShotJitteredNextCronRunMs(
        task.cron,
        task.createdAt,
        task.id,
        DEFAULT_CRON_JITTER_CONFIG
      ) ?? Infinity;
    if (next === Infinity) {
      console.error(
        '[cron] Scheduler: invalid or unsupported cron expression for task',
        task.id,
        task.cron
      );
    }
    return next;
  }
}
