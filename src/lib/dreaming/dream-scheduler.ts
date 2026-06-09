import path from 'path';
import os from 'os';
import fs from 'fs';
import { DreamEngine } from './dream-engine';
import type { DreamSchedulerConfig } from './dream-types';

const TAG = '[dream-scheduler]';
const GLOBAL_AGENT_ID = 'global';

export class DreamScheduler {
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;

  constructor(private config: DreamSchedulerConfig) {}

  start(): void {
    if (this.timer) {
      console.log(TAG, '调度器已在运行');
      return;
    }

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

      console.log(TAG, '全局 Dreaming 完成');
    } catch (err) {
      console.error(TAG, '全局 Dreaming 失败:', err);
      this.config.onError?.(err instanceof Error ? err : new Error(String(err)), GLOBAL_AGENT_ID);
    } finally {
      this.isRunning = false;
    }
  }

  private hasGlobalMemoryFiles(): boolean {
    const now = new Date().toISOString();
    const baseDir = path.join(os.homedir(), '.yione', 'memories');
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
