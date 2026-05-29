import fs from 'fs';
import path from 'path';
import os from 'os';
import { getDb, getAgentActivationState } from '../db';
import { DreamEngine } from './dream-engine';
import type { DreamSchedulerConfig } from './dream-types';

const TAG = '[dream-scheduler]';
const DREAM_INTERVAL_MS = 30 * 1000; // Agent 间间隔 30 秒

export class DreamScheduler {
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;

  constructor(private config: DreamSchedulerConfig) {}

  start(): void {
    if (this.timer) {
      console.log(TAG, '调度器已在运行');
      return;
    }

    // 计算距离下次 03:00 的时间
    const now = new Date();
    const next3am = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 3, 0, 0);
    if (next3am <= now) {
      next3am.setDate(next3am.getDate() + 1);
    }
    const delay = next3am.getTime() - now.getTime();

    console.log(TAG, `下次运行时间: ${next3am.toISOString()}，距离 ${Math.round(delay / 1000 / 60)} 分钟`);

    this.timer = setTimeout(() => {
      this.runAll().catch((err) => {
        console.error(TAG, '首次运行失败:', err);
      });
      // 之后每 24 小时运行一次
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
    if (this.isRunning) {
      console.log(TAG, '已有运行中，跳过本次');
      return;
    }

    this.isRunning = true;
    console.log(TAG, '开始批量 Dreaming...');

    try {
      const eligibleAgents = await this.selectEligibleAgents();
      console.log(TAG, `符合条件的 Agent: ${eligibleAgents.length} 个`, eligibleAgents.map((a) => a.id));

      for (const agent of eligibleAgents) {
        try {
          const engine = new DreamEngine({
            agentId: agent.id,
            agentName: agent.name,
            systemPrompt: agent.systemPrompt,
            memoryProvider: this.config.memoryProvider,
            callModel: this.config.callModel,
            getRecentMessages: this.config.getRecentMessages,
          });

          const result = await engine.run();
          if (result) {
            this.config.onComplete?.(result);
          }
        } catch (err) {
          console.error(TAG, `Agent ${agent.id} Dreaming 失败:`, err);
          this.config.onError?.(err instanceof Error ? err : new Error(String(err)), agent.id);
        }

        // Agent 间间隔，避免 API 限流
        if (eligibleAgents.indexOf(agent) < eligibleAgents.length - 1) {
          await this.sleep(DREAM_INTERVAL_MS);
        }
      }

      console.log(TAG, '批量 Dreaming 完成');
    } catch (err) {
      console.error(TAG, '批量运行失败:', err);
      this.config.onError?.(err instanceof Error ? err : new Error(String(err)));
    } finally {
      this.isRunning = false;
    }
  }

  private async selectEligibleAgents(): Promise<
    Array<{ id: string; name: string; systemPrompt: string; enabled: boolean }>
  > {
    const db = getDb();

    // 1. 从 agent_configs 获取所有 Agent
    const rows = db
      .prepare(
        "SELECT agent_id, config_json FROM agent_configs WHERE agent_id != '' AND agent_id IS NOT NULL"
      )
      .all() as Array<{ agent_id: string; config_json: string }>;

    const eligibleAgents: Array<{ id: string; name: string; systemPrompt: string; enabled: boolean }> = [];

    for (const row of rows) {
      const agentId = row.agent_id;

      // 2. 检查 enabled (is_active)
      const isEnabled = getAgentActivationState(agentId);
      if (!isEnabled) {
        console.log(TAG, `${agentId}: 未激活，跳过`);
        continue;
      }

      // 3. 检查 memories 目录
      const memoryDir = path.join(os.homedir(), '.yione', 'memories', agentId);
      if (!fs.existsSync(memoryDir)) {
        console.log(TAG, `${agentId}: 记忆目录不存在，跳过`);
        continue;
      }

      const files = fs.readdirSync(memoryDir);
      const hasMemoryFiles = files.some(
        (f) => f === 'MEMORY.md' || f === 'USER.md'
      );
      if (!hasMemoryFiles) {
        console.log(TAG, `${agentId}: 无记忆文件，跳过`);
        continue;
      }

      // 4. 解析 config_json 获取 name 和 systemPrompt
      let config: { title?: { zh?: string; en?: string }; systemPrompt?: string } = {};
      try {
        config = JSON.parse(row.config_json) as typeof config;
      } catch {
        console.warn(TAG, `${agentId}: 解析 config_json 失败`);
      }

      const name =
        config.title?.zh || config.title?.en || agentId;
      const systemPrompt = config.systemPrompt || '';

      eligibleAgents.push({
        id: agentId,
        name,
        systemPrompt,
        enabled: isEnabled,
      });
    }

    return eligibleAgents;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
