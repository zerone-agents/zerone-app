import type { CronStorage, CronTask } from '@zerone-agent/open-agent-sdk';

// Cron field ranges
const FIELD_RANGES = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12 },
  { min: 0, max: 6 },
];

interface CronFields {
  minute: number[];
  hour: number[];
  dayOfMonth: number[];
  month: number[];
  dayOfWeek: number[];
}

function expandField(field: string, range: { min: number; max: number }): number[] | null {
  const { min, max } = range;
  const out = new Set<number>();
  for (const part of field.split(',')) {
    const stepMatch = part.match(/^\*(?:\/(\d+))?$/);
    if (stepMatch) {
      const step = stepMatch[1] ? parseInt(stepMatch[1], 10) : 1;
      if (step < 1) return null;
      for (let i = min; i <= max; i += step) out.add(i);
      continue;
    }
    const rangeMatch = part.match(/^(\d+)-(\d+)(?:\/(\d+))?$/);
    if (rangeMatch) {
      const lo = parseInt(rangeMatch[1], 10);
      const hi = parseInt(rangeMatch[2], 10);
      const step = rangeMatch[3] ? parseInt(rangeMatch[3], 10) : 1;
      const isDow = min === 0 && max === 6;
      const effMax = isDow ? 7 : max;
      if (lo > hi || step < 1 || lo < min || hi > effMax) return null;
      for (let i = lo; i <= hi; i += step) {
        out.add(isDow && i === 7 ? 0 : i);
      }
      continue;
    }
    if (/^\d+$/.test(part)) {
      let n = parseInt(part, 10);
      if (min === 0 && max === 6 && n === 7) n = 0;
      if (n < min || n > max) return null;
      out.add(n);
      continue;
    }
    return null;
  }
  if (out.size === 0) return null;
  return Array.from(out).sort((a, b) => a - b);
}

function parseCronExpression(expr: string): CronFields | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const expanded: number[][] = [];
  for (let i = 0; i < 5; i++) {
    const result = expandField(parts[i], FIELD_RANGES[i]);
    if (!result) return null;
    expanded.push(result);
  }
  return {
    minute: expanded[0],
    hour: expanded[1],
    dayOfMonth: expanded[2],
    month: expanded[3],
    dayOfWeek: expanded[4],
  };
}

function computeNextCronRun(fields: CronFields, from: Date): Date | null {
  const minuteSet = new Set(fields.minute);
  const hourSet = new Set(fields.hour);
  const domSet = new Set(fields.dayOfMonth);
  const monthSet = new Set(fields.month);
  const dowSet = new Set(fields.dayOfWeek);
  const domWild = fields.dayOfMonth.length === 31;
  const dowWild = fields.dayOfWeek.length === 7;
  const t = new Date(from.getTime());
  t.setSeconds(0, 0);
  t.setMinutes(t.getMinutes() + 1);
  const maxIter = 366 * 24 * 60;
  for (let i = 0; i < maxIter; i++) {
    const month = t.getMonth() + 1;
    if (!monthSet.has(month)) {
      t.setMonth(t.getMonth() + 1, 1);
      t.setHours(0, 0, 0, 0);
      continue;
    }
    const dom = t.getDate();
    const dow = t.getDay();
    const dayMatches = domWild && dowWild
      ? true
      : domWild
        ? dowSet.has(dow)
        : dowWild
          ? domSet.has(dom)
          : domSet.has(dom) && dowSet.has(dow);
    if (!dayMatches) {
      t.setDate(t.getDate() + 1);
      t.setHours(0, 0, 0, 0);
      continue;
    }
    if (!hourSet.has(t.getHours())) {
      t.setHours(t.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!minuteSet.has(t.getMinutes())) {
      t.setMinutes(t.getMinutes() + 1);
      continue;
    }
    return t;
  }
  return null;
}

// Jitter config
const DEFAULT_CRON_JITTER_CONFIG = {
  recurringFrac: 0.1,
  recurringCapMs: 4 * 60 * 1000,
  oneShotMaxMs: 90 * 1000,
  oneShotFloorMs: 0,
  oneShotMinuteMod: 30,
  recurringMaxAgeMs: 7 * 24 * 60 * 60 * 1000,
};

type JitterConfig = typeof DEFAULT_CRON_JITTER_CONFIG;

function resolveConfig(config: Partial<JitterConfig>): JitterConfig {
  return { ...DEFAULT_CRON_JITTER_CONFIG, ...config };
}

function nextCronRunMs(cron: string, fromMs: number): number | null {
  const fields = parseCronExpression(cron);
  if (!fields) return null;
  const next = computeNextCronRun(fields, new Date(fromMs));
  return next ? next.getTime() : null;
}

function jitterFrac(taskId: string): number {
  const frac = parseInt(taskId.slice(0, 8), 16) / 0x1_0000_0000;
  return Number.isFinite(frac) ? frac : 0;
}

function jitteredNextCronRunMs(
  cron: string,
  fromMs: number,
  taskId: string,
  config?: Partial<JitterConfig>
): number | null {
  const cfg = resolveConfig(config || {});
  const t1 = nextCronRunMs(cron, fromMs);
  if (t1 === null) return null;
  const t2 = nextCronRunMs(cron, t1);
  if (t2 === null) return t1;
  const jitter = Math.min(jitterFrac(taskId) * cfg.recurringFrac * (t2 - t1), cfg.recurringCapMs);
  return t1 + jitter;
}

function oneShotJitteredNextCronRunMs(
  cron: string,
  fromMs: number,
  taskId: string,
  config?: Partial<JitterConfig>
): number | null {
  const cfg = resolveConfig(config || {});
  const t1 = nextCronRunMs(cron, fromMs);
  if (t1 === null) return null;
  if (new Date(t1).getMinutes() % cfg.oneShotMinuteMod !== 0) return t1;
  const lead = cfg.oneShotFloorMs + jitterFrac(taskId) * (cfg.oneShotMaxMs - cfg.oneShotFloorMs);
  return Math.max(t1 - lead, fromMs);
}

function isRecurringTaskAged(
  task: CronTask,
  now: number,
  maxAgeMs: number = DEFAULT_CRON_JITTER_CONFIG.recurringMaxAgeMs
): boolean {
  if (maxAgeMs === 0) return false;
  return Boolean(task.recurring && !task.permanent && now - task.createdAt >= maxAgeMs);
}

const CHECK_INTERVAL_MS = 30_000;

export type CronSchedulerOptions = {
  storage: CronStorage;
  onFire: (task: CronTask) => void | Promise<void>;
  activeTaskIds?: () => string[];
};

export class CronScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private checking = false;
  private readonly nextFireAt = new Map<string, number>();
  private readonly inFlight = new Set<string>();

  constructor(private readonly options: CronSchedulerOptions) {}

  start(): void {
    if (this.timer) return;

    this.stopped = false;

    // 如果有外部提供的 activeTaskIds，则将这些任务视为正在执行中，避免重复触发
    if (this.options.activeTaskIds) {
      for (const id of this.options.activeTaskIds()) {
        this.inFlight.add(id);
      }
    }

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
    if (this.timer) clearTimeout(this.timer);
    void this.check().finally(() => this.scheduleNextCheck());
  }

  // 计算下一次检查的时间，确保在所有任务的下次触发时间和固定检查间隔之间选择较早的一个，不超过 CHECK_INTERVAL_MS
  private scheduleNextCheck(): void {
    if (this.stopped) return;

    const now = Date.now();
    let minNext = now + CHECK_INTERVAL_MS;

    for (const next of this.nextFireAt.values()) {
      if (next < minNext) minNext = next;
    }

    const delay = Math.max(1_000, Math.min(minNext - now, CHECK_INTERVAL_MS));
    this.timer = setTimeout(() => {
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
      console.error('[cron] Scheduler: onFire failed for task', task.id, error);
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
