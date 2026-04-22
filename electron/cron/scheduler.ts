import {
  DEFAULT_CRON_JITTER_CONFIG,
  isRecurringTaskAged,
  jitteredNextCronRunMs,
  oneShotJitteredNextCronRunMs,
} from '@codeany/open-agent-sdk';
import type { CronStorage, CronTask } from '@codeany/open-agent-sdk';

const CHECK_INTERVAL_MS = 1000;

export type CronSchedulerOptions = {
  storage: CronStorage;
  onFire: (task: CronTask) => void | Promise<void>;
};

export class CronScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = true;
  private checking = false;
  private readonly nextFireAt = new Map<string, number>();
  private readonly inFlight = new Set<string>();

  constructor(private readonly options: CronSchedulerOptions) {}

  start(): void {
    if (this.timer) return;

    this.stopped = false;
    console.log('[cron] CronScheduler started');
    void this.check();
    this.timer = setInterval(() => {
      void this.check();
    }, CHECK_INTERVAL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.nextFireAt.clear();
    this.inFlight.clear();
    console.log('[cron] CronScheduler stopped');
  }

  /**
   * check函数的作用是检查当前存储中的cron任务，并根据它们的cron表达式和上次触发时间计算下一次触发时间。如果当前时间已经超过了某个任务的下一次触发时间，并且该任务不在执行中，则调用process函数来触发该任务。这个函数还会清理已经过期的任务，并确保在检查过程中不会重复处理同一个任务。
   * @returns 
   */
  private async check(): Promise<void> {
    if (this.stopped || this.checking) return;

    this.checking = true;
    try {
      const tasks = await this.options.storage.load();
      if (this.stopped) return;

      // if (tasks.length > 0) {
      //   console.log('[cron] Scheduler: loaded', tasks.length, 'task(s)');
      // }

      const now = Date.now();
      const seen = new Set<string>();

      for (const task of tasks) {
        seen.add(task.id);
        try {
          await this.process(task, now);
        } catch (error) {
          console.error('[cron] Scheduler: process failed for task', task.id, error);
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

  private async process(task: CronTask, now: number): Promise<void> {
    if (this.inFlight.has(task.id)) return;

    let next = this.nextFireAt.get(task.id);
    if (next === undefined) {
      next = this.computeNextFireAt(task);
      this.nextFireAt.set(task.id, next);
    }

    if (now < next) return;

    this.inFlight.add(task.id);
    console.log('[cron] Scheduler: firing task', task.id, `(${task.cron})`);
    try {
      await this.options.onFire(task);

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
      } else {
        this.nextFireAt.delete(task.id);
        await this.options.storage.remove([task.id]);
        console.log('[cron] Scheduler: removing expired task', task.id);
      }
    } catch (error) {
      console.error('[cron] Scheduler: onFire failed for task', task.id, error);
      // 退避 5 秒再试，避免 onFire 持续失败时每秒都重试
      this.nextFireAt.set(task.id, now + CHECK_INTERVAL_MS * 5);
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
