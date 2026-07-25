import path from 'path';
import os from 'os';
import fs from 'fs';
import { DreamEngine } from './dream-engine';
import type { DreamSchedulerConfig } from './dream-types';
import { getSetting, setSetting } from '@/lib/db';

const TAG = '[dream-scheduler]';
const CATCHUP_THRESHOLD_MS = 25 * 60 * 60 * 1000;
const DREAM_LAST_RUN_SETTING = 'dream_last_run_at';

function defaultLegacyLastRunFile(): string {
  return path.join(process.env.ZERONE_DATA_DIR || path.join(os.homedir(), '.zerone'), 'dream-last-run.json');
}

export class DreamScheduler {
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;

  constructor(private config: DreamSchedulerConfig) {}

  start(): void {
    if (this.timer) {
      console.log(TAG, '调度器已在运行');
      return;
    }

    this.scheduleNext();

    if (this.shouldCatchUp()) {
      console.log(TAG, '检测到休眠补偿：距上次运行已超过阈值，立即执行');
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
    this.isRunning = false;
  }

  async runAll(): Promise<void> {
    const now = new Date();
    const isRunning = this.isRunning;
    console.log(TAG, `[${now.toISOString()}] 运行状态检查: isRunning=${isRunning}`);
    if (isRunning) {
      console.log(TAG, `[${now.toISOString()}] 运行状态检查结果: 已有运行中，跳过本次`);
      return;
    }

    this.isRunning = true;
    console.log(TAG, `开始全局 Dreaming... 当前时间: ${new Date().toISOString()}`);

    try {
      const engine = new DreamEngine({
        systemPrompt: this.config.systemPrompt,
        memoryProvider: this.config.memoryProvider,
        callAgent: this.config.callAgent,
        getRecentMessages: this.config.getRecentMessages,
      });

      const result = await engine.run();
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

  private shouldCatchUp(): boolean {
    const lastRun = this.loadLastRun();
    if (!lastRun) return false;
    const elapsed = Date.now() - lastRun;
    console.log(TAG, `休眠补偿检查: 上次运行=${new Date(lastRun).toISOString()}, 距今=${Math.round(elapsed / 1000 / 60)} 分钟, 阈值=${CATCHUP_THRESHOLD_MS / 1000 / 60} 分钟`);
    return elapsed >= CATCHUP_THRESHOLD_MS;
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
