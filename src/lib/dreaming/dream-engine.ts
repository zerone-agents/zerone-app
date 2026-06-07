import type {
  DreamingConfig,
  DreamingResult,
  ToolCallRecord,
} from './dream-types';
import { buildDreamingSystemPrompt, buildDreamingUserPrompt } from './dream-prompt';
import type { FileMemoryProvider } from '../memory/file-provider';
import type { QueryResult } from '@zerone-agent/open-agent-sdk';

const TAG = '[dream-engine]';

export class DreamEngine {
  private static runningAgents = new Set<string>();
  private auditLogger: { save(result: DreamingResult): Promise<void> };

  constructor(private config: DreamingConfig) {
    this.auditLogger = createAuditLogger(config.agentId);
  }

  async run(): Promise<DreamingResult | null> {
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

      await this.auditLogger.save(finalResult);

      console.log(
        TAG,
        `${this.config.agentId} Dreaming 完成，耗时 ${durationMs}ms，工具调用数: ${result.summary.toolCallCount}`,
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
    const provider = this.config.memoryProvider as FileMemoryProvider;
    const [memoryEntries, userEntries, recentMessages] = await Promise.all([
      provider.getAll(this.config.agentId, 'memory'),
      provider.getAll(this.config.agentId, 'user'),
      this.config.getRecentMessages(this.config.agentId, 20),
    ]);

    const memoryStats = await provider.getStats(this.config.agentId, 'memory');
    const userStats = await provider.getStats(this.config.agentId, 'user');

    const workspaceGroups = provider.getAgentWorkspaceEntries(this.config.agentId);
    const workspaceEntries = workspaceGroups.flatMap((g) => g.entries);
    const workspaceSnapshot = workspaceEntries.map((e) => `- ${e.content}`).join('\n');
    const workspaceStats = workspaceEntries.length > 0
      ? { used: workspaceEntries.reduce((s, e) => s + e.content.length, 0), limit: 10000, percentage: Math.min(100, Math.round((workspaceEntries.reduce((s, e) => s + e.content.length, 0) / 10000) * 100)) }
      : undefined;

    const memorySnapshot = memoryEntries.map((e) => `- ${e.content}`).join('\n');
    const userSnapshot = userEntries.map((e) => `- ${e.content}`).join('\n');
    const recentMessagesText = recentMessages
      .map((m) => `[${m.role}]: ${m.content}`)
      .join('\n');

    const promptInput = {
      agentName: this.config.agentName,
      systemPrompt: this.config.systemPrompt,
      memorySnapshot,
      userSnapshot,
      workspaceSnapshot: workspaceSnapshot || undefined,
      recentMessages: recentMessagesText,
      stats: { memory: memoryStats, user: userStats, workspace: workspaceStats },
    };

    const systemPrompt = buildDreamingSystemPrompt(promptInput);
    const userPrompt = buildDreamingUserPrompt(promptInput);

    console.log(TAG, `${this.config.agentId} 调用 agent，system prompt: ${systemPrompt.length} 字符，user prompt: ${userPrompt.length} 字符`);

    const result = await this.config.callAgent(systemPrompt, userPrompt);

    if (!result) {
      return {
        timestamp: new Date().toISOString(),
        agentId: this.config.agentId,
        summary: { totalEntries: memoryEntries.length + userEntries.length + workspaceEntries.length, toolCallCount: 0 },
        analysisText: 'Agent call failed',
        toolCalls: [],
      };
    }

    const toolCalls = extractToolCallResults(result);
    const totalEntries = memoryEntries.length + userEntries.length + workspaceEntries.length;

    return {
      timestamp: new Date().toISOString(),
      agentId: this.config.agentId,
      summary: {
        totalEntries,
        toolCallCount: toolCalls.length,
      },
      analysisText: result.text,
      toolCalls,
    };
  }
}

function extractToolCallResults(result: QueryResult): ToolCallRecord[] {
  const records: ToolCallRecord[] = [];
  const toolResults = new Map<string, { name: string; input: Record<string, unknown> }>();
  const toolOutputs = new Map<string, { output: string; isError: boolean }>();

  for (const msg of result.messages) {
    if (msg.type !== 'assistant') continue;
    const content = typeof msg.message.content === 'string' ? [] : msg.message.content;
    for (const block of content) {
      if (typeof block === 'object' && 'type' in block && block.type === 'tool_use' && block.name === 'Memory') {
        const typed = block as { id: string; name: string; input: Record<string, unknown> };
        toolResults.set(typed.id, { name: typed.name, input: typed.input });
      }
    }
  }

  for (const msg of result.messages) {
    if (msg.type !== 'user') continue;
    const content = typeof msg.message.content === 'string' ? [] : msg.message.content as Array<unknown>;
    for (const block of content) {
      if (typeof block === 'object' && block !== null && 'type' in block) {
        const b = block as { type: string; tool_use_id?: string; content?: string | Array<unknown>; is_error?: boolean };
        if (b.type === 'tool_result' && b.tool_use_id) {
          const output = typeof b.content === 'string' ? b.content : JSON.stringify(b.content);
          toolOutputs.set(b.tool_use_id, { output, isError: !!b.is_error });
        }
      }
    }
  }

  for (const [id, { input }] of toolResults) {
    const output = toolOutputs.get(id);
    records.push({
      action: String(input.action ?? ''),
      target: String(input.target ?? ''),
      ok: output ? !output.isError : false,
      message: output?.output ?? 'no result',
    });
  }

  return records;
}

function createAuditLogger(agentId: string) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os');
  const AUDIT_RETENTION_DAYS = 30;
  const logDir = path.join(os.homedir(), '.yione', 'memories', agentId, 'dreaming');
  if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });

  return {
    async save(result: DreamingResult): Promise<void> {
      const dateStr = result.timestamp.split('T')[0];
      const logPath = path.join(logDir, `${dateStr}.json`);
      let finalPath = logPath;
      let counter = 1;
      while (fs.existsSync(finalPath)) {
        finalPath = path.join(logDir, `${dateStr}_${counter}.json`);
        counter++;
      }
      fs.writeFileSync(finalPath, JSON.stringify(result, null, 2), 'utf-8');
      console.log(`[DreamAudit] 日志已保存: ${finalPath}`);

      if (!fs.existsSync(logDir)) return;
      const files = fs.readdirSync(logDir);
      const cutoff = Date.now() - AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        try {
          const stats = fs.statSync(path.join(logDir, file));
          if (stats.mtime.getTime() < cutoff) fs.unlinkSync(path.join(logDir, file));
        } catch { /* ignore */ }
      }
    },
  };
}
