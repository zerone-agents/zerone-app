import type {
  DreamingConfig,
  DreamingResult,
  DreamOperation,
  DreamAnalysisItem,
} from './dream-types';
import { buildDreamingPrompt } from './dream-prompt';
import { calculateCompositeScore } from './dream-scoring';
import { DreamAuditLogger } from './dream-audit';

const TAG = '[dream-engine]';

export class DreamEngine {
  private static runningAgents = new Set<string>();
  private auditLogger: DreamAuditLogger;

  constructor(private config: DreamingConfig) {
    this.auditLogger = new DreamAuditLogger(config.agentId);
  }

  async run(): Promise<DreamingResult | null> {
    // 防重入：内存级锁
    if (DreamEngine.runningAgents.has(this.config.agentId)) {
      console.log(TAG, `${this.config.agentId} 已在运行中，跳过`);
      return null;
    }

    DreamEngine.runningAgents.add(this.config.agentId);
    const startTime = Date.now();

    try {
      const result = await this.executeDreaming();
      const durationMs = Date.now() - startTime;

      const finalResult: DreamingResult = {
        ...result,
        durationMs,
      };

      // 保存审计日志
      await this.auditLogger.save(finalResult);

      console.log(
        TAG,
        `${this.config.agentId} Dreaming 完成，耗时 ${durationMs}ms，操作数: ${result.operations.length}`
      );

      return finalResult;
    } catch (err) {
      console.error(TAG, `${this.config.agentId} Dreaming 失败:`, err);
      throw err;
    } finally {
      DreamEngine.runningAgents.delete(this.config.agentId);
    }
  }

  private async executeDreaming(): Promise<Omit<DreamingResult, 'durationMs'>> {
    // 1. 收集原料
    const [memoryEntries, userEntries, recentMessages] = await Promise.all([
      this.config.memoryProvider.getAll(this.config.agentId, 'memory'),
      this.config.memoryProvider.getAll(this.config.agentId, 'user'),
      this.config.getRecentMessages(this.config.agentId, 20),
    ]);

    const memoryStats = await this.config.memoryProvider.getStats(this.config.agentId, 'memory');
    const userStats = await this.config.memoryProvider.getStats(this.config.agentId, 'user');

    const memorySnapshot = memoryEntries.map((e) => `- ${e.content}`).join('\n');
    const userSnapshot = userEntries.map((e) => `- ${e.content}`).join('\n');
    const recentMessagesText = recentMessages
      .map((m) => `[${m.role}]: ${m.content}`)
      .join('\n');

    // 2. 构建 Prompt
    const prompt = buildDreamingPrompt({
      agentName: this.config.agentName,
      systemPrompt: this.config.systemPrompt,
      memorySnapshot,
      userSnapshot,
      recentMessages: recentMessagesText,
      stats: { memory: memoryStats, user: userStats },
    });

    // 3. 调用模型分析
    console.log(TAG, `${this.config.agentId} 调用模型分析，prompt 长度: ${prompt.length}`);
    const response = await this.config.callModel(prompt);
    const parsed = this.safeParseResponse(response);

    // 4. 确保 composite 分数已计算
    for (const item of parsed.analysis) {
      if (typeof item.composite !== 'number') {
        item.composite = calculateCompositeScore(item.scores);
      }
    }

    // 5. 执行操作（单条容错）
    const executionResults: Array<{ ok: boolean; message: string }> = [];
    for (const op of parsed.operations) {
      try {
        const result = await this.executeOperation(op);
        executionResults.push(result);
      } catch (err) {
        executionResults.push({
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // 6. 生成结果
    const totalEntries = memoryEntries.length + userEntries.length;
    const avgScore =
      parsed.analysis.length > 0
        ? Math.round(
            (parsed.analysis.reduce((acc, item) => acc + item.composite, 0) /
              parsed.analysis.length) *
              10
          ) / 10
        : 0;

    return {
      timestamp: new Date().toISOString(),
      agentId: this.config.agentId,
      summary: {
        totalEntries,
        operations: parsed.operations.length,
        avgScore,
        highValueCount: parsed.analysis.filter((a) => a.composite >= 7).length,
        mediumValueCount: parsed.analysis.filter(
          (a) => a.composite >= 4 && a.composite < 7
        ).length,
        removedCount: parsed.operations.filter((o) => o.action === 'remove').length,
      },
      analysis: parsed.analysis,
      operations: parsed.operations,
      executionResults,
    };
  }

  private safeParseResponse(response: string): {
    analysis: DreamAnalysisItem[];
    operations: DreamOperation[];
  } {
    // 清理 markdown 代码块
    const cleaned = response
      .replace(/^```json\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    const parsed = JSON.parse(cleaned) as {
      analysis?: unknown[];
      operations?: unknown[];
    };

    return {
      analysis: Array.isArray(parsed.analysis)
        ? parsed.analysis.filter(this.isValidAnalysisItem)
        : [],
      operations: Array.isArray(parsed.operations)
        ? parsed.operations.filter(this.isValidOperation)
        : [],
    };
  }

  private isValidAnalysisItem(item: unknown): item is DreamAnalysisItem {
    if (!item || typeof item !== 'object') return false;
    const i = item as Record<string, unknown>;
    return (
      typeof i.original === 'string' &&
      typeof i.scores === 'object' &&
      i.scores !== null &&
      typeof (i.scores as Record<string, unknown>).relevance === 'number' &&
      typeof (i.scores as Record<string, unknown>).accuracy === 'number' &&
      typeof (i.scores as Record<string, unknown>).uniqueness === 'number' &&
      typeof (i.scores as Record<string, unknown>).conciseness === 'number' &&
      typeof i.composite === 'number' &&
      ['keep', 'merge', 'remove', 'rewrite'].includes(i.suggestion as string) &&
      typeof i.reason === 'string'
    );
  }

  private isValidOperation(op: unknown): op is DreamOperation {
    if (!op || typeof op !== 'object') return false;
    const o = op as Record<string, unknown>;
    return (
      ['add', 'replace', 'remove'].includes(o.action as string) &&
      ['memory', 'user'].includes(o.target as string) &&
      typeof o.score === 'number'
    );
  }

  private async executeOperation(
    op: DreamOperation
  ): Promise<{ ok: boolean; message: string }> {
    const { agentId, memoryProvider } = this.config;

    switch (op.action) {
      case 'add': {
        if (!op.content) throw new Error('add 操作缺少 content');
        return memoryProvider.add(agentId, op.target, op.content);
      }
      case 'replace': {
        if (!op.oldText || !op.newText)
          throw new Error('replace 操作缺少 oldText 或 newText');
        return memoryProvider.replace(agentId, op.target, op.oldText, op.newText);
      }
      case 'remove': {
        if (!op.oldText) throw new Error('remove 操作缺少 oldText');
        return memoryProvider.remove(agentId, op.target, op.oldText);
      }
      default:
        throw new Error(`未知操作: ${op.action}`);
    }
  }
}
