import path from 'path';
import os from 'os';
import fs from 'fs';
import { DreamEngine } from './dream-engine';
import type { DreamSchedulerConfig } from './dream-types';

const TAG = '[dream-scheduler]';
const GLOBAL_AGENT_ID = 'global';
const LAST_RUN_FILE = path.join(os.homedir(), '.yione', 'dream-last-run.json');
const CATCHUP_THRESHOLD_MS = 25 * 60 * 60 * 1000;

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
      if (!this.hasGlobalMemoryFiles()) {
        console.log(TAG, '全局记忆文件不存在，跳过本次');
        return;
      }

      const engine = new DreamEngine({
        agentId: GLOBAL_AGENT_ID,
        agentName: GLOBAL_AGENT_ID,
        systemPrompt: '',
        memoryProvider: this.config.memoryProvider,
        callAgent: this.config.callAgent,
        getRecentMessages: this.config.getRecentMessages,
        workspaceProvider: this.config.workspaceProvider,
      });

      const result = await engine.run();
      if (result) {
        this.config.onComplete?.(result);
      }

      this.saveLastRun();
      console.log(TAG, '全局 Dreaming 完成');
    } catch (err) {
      console.error(TAG, '全局 Dreaming 失败:', err);
      this.config.onError?.(err instanceof Error ? err : new Error(String(err)), GLOBAL_AGENT_ID);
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
      if (!fs.existsSync(LAST_RUN_FILE)) return null;
      const data = JSON.parse(fs.readFileSync(LAST_RUN_FILE, 'utf-8'));
      return typeof data.timestamp === 'number' ? data.timestamp : null;
    } catch {
      return null;
    }
  }

  private saveLastRun(): void {
    try {
      const dir = path.dirname(LAST_RUN_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(LAST_RUN_FILE, JSON.stringify({ timestamp: Date.now() }), 'utf-8');
    } catch (err) {
      console.warn(TAG, '保存 last-run 时间戳失败:', err);
    }
  }

  private hasGlobalMemoryFiles(): boolean {
    const now = new Date().toISOString();
    const baseDir = this.config.memoriesDir ?? path.join(os.homedir(), '.yione', 'memories');
    if (!fs.existsSync(baseDir)) {
      console.log(TAG, `[${now}] 全局记忆目录不存在: ${baseDir}`);
      return false;
    }
    const files = fs.readdirSync(baseDir);
    const hasMemory = files.includes('MEMORY.md') || files.includes('USER.md');
    console.log(TAG, `[${now}] 检查全局记忆文件: ${hasMemory ? '存在' : '不存在'} (${files.join(', ')})`);
    return hasMemory;
  }
}
