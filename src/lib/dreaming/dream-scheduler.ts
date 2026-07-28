import path from 'path';
import os from 'os';
import fs from 'fs';
import { DreamEngine } from './dream-engine';
import type { DreamSchedulerConfig } from './dream-types';
import { getSetting, setSetting } from '@/lib/db';

const TAG = '[dream-scheduler]';
const DREAM_LAST_RUN_SETTING = 'dream_last_run_at';
const DREAM_HEALTH_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const SYSTEM_SLEEP_INTERRUPTED_REASON = 'Dreaming interrupted because the system is sleeping';

function defaultLegacyLastRunFile(): string {
  return path.join(process.env.ZERONE_DATA_DIR || path.join(os.homedir(), '.zerone'), 'dream-last-run.json');
}

export class DreamScheduler {
  private timer: NodeJS.Timeout | null = null;
  private healthCheckTimer: NodeJS.Timeout | null = null;
  private isRunning = false;
  private systemSleeping = false;
  private activeController: AbortController | null = null;
  private activeRun: Promise<void> | null = null;

  constructor(private config: DreamSchedulerConfig) {}

  start(): void {
    if (this.timer) {
      console.log(TAG, '调度器已在运行');
      return;
    }

    this.scheduleNext();
    this.startHealthCheck();

    if (this.shouldCompensateLatestMissedRun()) {
      console.log(TAG, '检测到启动前错过的 Dreaming，补跑最近一次');
      this.runAll().catch((err) => {
        console.error(TAG, '休眠补偿运行失败:', err);
      });
    }
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.healthCheckTimer) {
      clearInterval(this.healthCheckTimer);
      this.healthCheckTimer = null;
    }
    this.isRunning = false;
    this.activeController?.abort(new Error('Dreaming scheduler stopped'));
    this.activeController = null;
  }

  async suspendForSystemSleep(): Promise<void> {
    this.systemSleeping = true;
    if (this.timer) {
      clearTimeout(this.timer);
      clearInterval(this.timer);
      this.timer = null;
    }
    this.activeController?.abort(new Error(SYSTEM_SLEEP_INTERRUPTED_REASON));
    await this.activeRun;
  }

  async resumeFromSystemSleep(): Promise<void> {
    if (!this.systemSleeping) return;
    this.systemSleeping = false;
    if (this.shouldCompensateLatestMissedRun()) {
      console.log(TAG, '检测到睡眠期间错过的 Dreaming，补跑最近一次');
      void this.runAll();
    }
    this.scheduleNext();
  }

  async runAll(): Promise<void> {
    const now = new Date();
    if (this.systemSleeping) return;
    const isRunning = this.isRunning;
    console.log(TAG, `[${now.toISOString()}] 运行状态检查: isRunning=${isRunning}`);
    if (isRunning) {
      console.log(TAG, `[${now.toISOString()}] 运行状态检查结果: 已有运行中，跳过本次`);
      return;
    }

    this.isRunning = true;
    const controller = new AbortController();
    this.activeController = controller;
    console.log(TAG, `开始全局 Dreaming... 当前时间: ${new Date().toISOString()}`);

    try {
      const engine = new DreamEngine({
        systemPrompt: this.config.systemPrompt,
        memoryProvider: this.config.memoryProvider,
        callAgent: this.config.callAgent,
        getRecentMessages: this.config.getRecentMessages,
        auditDir: this.config.auditDir,
      });

      const run = engine.run({ abortSignal: controller.signal });
      this.activeRun = run.then(() => undefined, () => undefined);
      const result = await run;
      if (result) {
        this.config.onComplete?.(result);
        this.saveLastRun();
        console.log(TAG, '全局 Dreaming 完成');
      } else {
        const error = new Error('Dreaming Agent 调用失败，未生成结果。');
        console.warn(TAG, '全局 Dreaming 未完成，不更新 last-run');
        this.config.onError?.(error);
      }
    } catch (err) {
      console.error(TAG, '全局 Dreaming 失败:', err);
      this.config.onError?.(err instanceof Error ? err : new Error(String(err)));
    } finally {
      this.isRunning = false;
      if (this.activeController === controller) this.activeController = null;
      this.activeRun = null;
    }
  }

  private scheduleNext(): void {
    const now = new Date();
    const next3am = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 3, 0, 0);
    const isPast = next3am <= now;
    console.log(TAG, `[${now.toISOString()}] 时间检查: 目标=${next3am.toISOString()}, 当前>=目标=${isPast}`);
    if (isPast) {
      next3am.setDate(next3am.getDate() + 1);
      console.log(TAG, `[${now.toISOString()}] 时间检查结果: 已过，调整到明天 ${next3am.toISOString()}`);
    } else {
      console.log(TAG, `[${now.toISOString()}] 时间检查结果: 未过，今天执行`);
    }
    const delay = next3am.getTime() - now.getTime();

    console.log(TAG, `[${now.toISOString()}] 下次运行时间: ${next3am.toISOString()}，距离 ${Math.round(delay / 1000 / 60)} 分钟`);

    this.timer = setTimeout(() => {
      this.runAll().catch((err) => {
        console.error(TAG, '首次运行失败:', err);
      });
      this.timer = setInterval(() => {
        this.runAll().catch((err) => {
          console.error(TAG, '定时运行失败:', err);
        });
      }, 24 * 60 * 60 * 1000);
    }, delay);
  }

  private startHealthCheck(): void {
    this.healthCheckTimer = setInterval(() => {
      if (!this.shouldCompensateLatestMissedRun()) return;

      console.log(TAG, '检测到错过最近一次凌晨 3 点的 Dreaming，执行补偿');
      void this.runAll();
    }, DREAM_HEALTH_CHECK_INTERVAL_MS);
    this.healthCheckTimer.unref?.();
  }

  private shouldCompensateLatestMissedRun(now = new Date()): boolean {
    const latestScheduledRun = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 3, 0, 0);
    if (latestScheduledRun > now) latestScheduledRun.setDate(latestScheduledRun.getDate() - 1);
    const lastRun = this.loadLastRun();
    return !lastRun || lastRun < latestScheduledRun.getTime();
  }

  private loadLastRun(): number | null {
    try {
      const stored = Number(getSetting(DREAM_LAST_RUN_SETTING));
      if (Number.isFinite(stored) && stored > 0) return stored;

      const legacyLastRunFile = this.config.legacyLastRunFile ?? defaultLegacyLastRunFile();
      if (!fs.existsSync(legacyLastRunFile)) return null;
      const data = JSON.parse(fs.readFileSync(legacyLastRunFile, 'utf-8')) as { timestamp?: unknown };
      if (typeof data.timestamp !== 'number' || !Number.isFinite(data.timestamp)) return null;

      setSetting(DREAM_LAST_RUN_SETTING, String(data.timestamp));
      fs.unlinkSync(legacyLastRunFile);
      return data.timestamp;
    } catch {
      return null;
    }
  }

  private saveLastRun(): void {
    try {
      setSetting(DREAM_LAST_RUN_SETTING, String(Date.now()));
      const legacyLastRunFile = this.config.legacyLastRunFile ?? defaultLegacyLastRunFile();
      if (fs.existsSync(legacyLastRunFile)) fs.unlinkSync(legacyLastRunFile);
    } catch (err) {
      console.warn(TAG, '保存 Dreaming 上次运行时间失败:', err);
    }
  }
}
