import type {
  DreamingConfig,
  DreamingResult,
  ToolCallRecord,
} from './dream-types';
import { buildDreamingSystemPrompt, buildDreamingUserPrompt } from './dream-prompt';
import { formatMemoryRecordProjection } from '@/lib/memory/record-format';
import type { FileMemoryProvider } from '../memory/file-provider';
import type { QueryResult } from '@zerone-agent/agent-sdk';
import type { MemoryEntry } from '../memory/types';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { WORKSPACE_MEMORY_LIMIT } from '../memory/format';
import { totalWeightedMemoryLength } from '../memory/length';
import { createDiagnosticLogger } from '../diagnostic-log';

const TAG = '[dream-engine]';
const GLOBAL_AGENT_ID = 'global';
const diagnosticLog = createDiagnosticLogger({ source: 'server' });

export class DreamEngine {
  private isRunning = false;
  private auditLogger: { save(result: DreamingResult): Promise<void> };

  constructor(private config: DreamingConfig) {
    this.auditLogger = createAuditLogger(config.auditDir);
  }

  async run(options: { abortSignal?: AbortSignal } = {}): Promise<DreamingResult | null> {
    if (this.isRunning) {
      console.log(TAG, `${GLOBAL_AGENT_ID} 已在运行中，跳过`);
      return null;
    }

    this.isRunning = true;
    const startTime = Date.now();
    diagnosticLog.info('dreaming.run-started', { agentId: GLOBAL_AGENT_ID });

    try {
      const result = await this.executeDreaming(options);
      if (!result) {
        await this.saveFailure(startTime, new Error('Dreaming Agent 调用未生成结果。'));
        return null;
      }
      const durationMs = Date.now() - startTime;

      const finalResult: DreamingResult = {
        ...result,
        durationMs,
      };

      await this.auditLogger.save(finalResult);
      diagnosticLog.info('dreaming.run-completed', {
        agentId: GLOBAL_AGENT_ID,
        durationMs,
        toolCallCount: result.summary.toolCallCount,
        removedWorkspaceEntries: result.promotedCleanups.reduce((sum, cleanup) => sum + cleanup.removedCount, 0),
      });

      return finalResult;
    } catch (err) {
      await this.saveFailure(startTime, err);
      console.error(TAG, `${GLOBAL_AGENT_ID} Dreaming 失败:`, err);
      throw err;
    } finally {
      this.isRunning = false;
    }
  }

  private async executeDreaming(options: { abortSignal?: AbortSignal }): Promise<Omit<DreamingResult, 'durationMs'> | null> {
    const provider = this.config.memoryProvider as FileMemoryProvider;
    const memoryEntries = await provider.getAll('memory');
    const userEntries = await provider.getAll('user');
    const recentMessages = await this.config.getRecentMessages(20);

    const memoryStats = await provider.getStats('memory');
    const userStats = await provider.getStats('user');

    const workspaceGroups = provider.getAgentWorkspaceEntries();
    const workspaceEntries = (Array.isArray(workspaceGroups) ? workspaceGroups : []).flatMap((g) =>
      (g.entries ?? []).map((e) => ({ workDir: g.workDir, id: e.id, revision: e.revision, content: e.content })),
    );
    const workspaceStats = workspaceGroups.map((group) => {
      const used = totalWeightedMemoryLength(group.entries.map((entry) => entry.content));
      return {
        workDir: group.workDir,
        used,
        limit: WORKSPACE_MEMORY_LIMIT,
        percentage: Math.min(100, Math.round((used / WORKSPACE_MEMORY_LIMIT) * 100)),
      };
    });

    const memorySnapshot = memoryEntries.map((entry) => formatMemoryRecordProjection(entry.content, entry.importance ?? 50, entry.updatedAt)).join('\n\n---\n\n');
    const userSnapshot = userEntries.map((entry) => formatMemoryRecordProjection(entry.content, entry.importance ?? 50, entry.updatedAt)).join('\n\n---\n\n');
    const recentMessagesText = recentMessages
      .map((m) => `[${m.role}]: ${m.content}`)
      .join('\n');

    const groupsToProcess = workspaceGroups.filter((group) => group.entries.length > 0);
    const passes: Array<typeof groupsToProcess[number] | undefined> = [undefined, ...groupsToProcess];
    const passResults: QueryResult[] = [];

    for (const group of passes) {
      if (options.abortSignal?.aborted) return null;
      const passWorkspaceSnapshot = group
        ? [`### ${group.workDir}`, group.entries.map((entry) => formatMemoryRecordProjection(entry.content, entry.importance ?? 50, entry.updatedAt)).join('\n\n---\n\n')].join('\n')
        : undefined;
      const promptInput = {
        systemPrompt: this.config.systemPrompt,
        memorySnapshot,
        userSnapshot,
        workspaceSnapshot: passWorkspaceSnapshot,
        recentMessages: recentMessagesText,
        stats: { memory: memoryStats, user: userStats, workspaces: group ? [workspaceStats.find((stat) => stat.workDir === group.workDir)!] : [] },
      };
      const result = await this.config.callAgent(
        buildDreamingSystemPrompt(promptInput),
        buildDreamingUserPrompt(promptInput),
        { ...options, ...(group ? { workspace: group.workDir } : {}) },
      );
      if (result) passResults.push(result);
    }

    if (passResults.length === 0) return null;

    const rawToolCalls = passResults.flatMap(extractToolCallResults);
    const analysisText = passResults.map((result) => result.text?.trim() ?? '').filter(Boolean).join('\n\n');
    if (!analysisText && rawToolCalls.length === 0) {
      console.warn(TAG, `${GLOBAL_AGENT_ID} Agent 返回空结果，不记录为成功`);
      return null;
    }

    const addedContents = new Set(
      rawToolCalls
        .filter((c) => c.action === 'add' && c.target === 'memory' && typeof c.content === 'string')
        .map((c) => c.content as string),
    );

    const promotedCleanups = await this.cleanupPromotedFromWorkspaces(addedContents, workspaceGroups);

    const toolCalls: ToolCallRecord[] = rawToolCalls.map((c) => ({
      ...c,
      promotedFromWorkspace: typeof c.content === 'string' && addedContents.has(c.content) && isFromWorkspace(workspaceEntries, c.content),
    }));

    const totalEntries = memoryEntries.length + userEntries.length + workspaceEntries.length;

    return {
      timestamp: new Date().toISOString(),
      agentId: GLOBAL_AGENT_ID,
      status: 'succeeded',
      summary: {
        totalEntries,
        toolCallCount: toolCalls.length,
      },
      analysisText,
      toolCalls,
      promotedCleanups,
    };
  }

  private async saveFailure(startTime: number, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    const status = /system is sleeping|sleep-interrupted/i.test(message)
      ? 'sleep-interrupted'
      : /abort|timeout|timed out/i.test(message) ? 'timeout' : 'failed';
    diagnosticLog.error('dreaming.run-failed', error, {
      agentId: GLOBAL_AGENT_ID,
      status,
      durationMs: Date.now() - startTime,
    });
    try {
      await this.auditLogger.save({
        timestamp: new Date().toISOString(),
        agentId: GLOBAL_AGENT_ID,
        status,
        durationMs: Date.now() - startTime,
        summary: { totalEntries: 0, toolCallCount: 0 },
        analysisText: '',
        toolCalls: [],
        promotedCleanups: [],
        error: message,
      });
    } catch (auditError) {
      console.warn(TAG, `${GLOBAL_AGENT_ID} Dreaming 失败审计写入失败:`, auditError);
    }
  }

  private async cleanupPromotedFromWorkspaces(
    addedContents: Set<string>,
    workspaceGroups: Array<{ workDir: string; entries: MemoryEntry[] }>,
  ): Promise<Array<{ workDir: string; removedCount: number }>> {
    if (addedContents.size === 0 || workspaceGroups.length === 0) return [];

    const memoryProvider = this.config.memoryProvider as FileMemoryProvider;
    const cleanups: Array<{ workDir: string; removedCount: number }> = [];

    for (const group of workspaceGroups) {
      const matched = (group.entries ?? [])
        .filter((e) => addedContents.has(e.content))
        .map((e) => e.content);
      if (matched.length === 0) continue;
      try {
        const removed = await memoryProvider.removeWorkspaceContents(group.workDir, matched);
        if (removed > 0) {
          cleanups.push({ workDir: group.workDir, removedCount: removed });
          console.log(TAG, `工作区 ${group.workDir} 晋升后清理 ${removed} 条`);
        }
      } catch (err) {
        console.warn(TAG, `工作区 ${group.workDir} 清理失败`, err);
      }
    }

    return cleanups;
  }
}

function isFromWorkspace(
  workspaceEntries: Array<{ content: string }>,
  content: string,
): boolean {
  return workspaceEntries.some((e) => e.content === content);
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
    const action = String(input.action ?? '');
    const target = String(input.target ?? '');
    const contentValue = input.content;
    records.push({
      action,
      target,
      ok: output ? !output.isError : false,
      message: output?.output ?? 'no result',
      content: typeof contentValue === 'string' ? contentValue : undefined,
    });
  }

  return records;
}

function createAuditLogger(auditDir?: string) {
  const AUDIT_RETENTION_DAYS = 30;
  const logDir = auditDir ?? path.join(process.env.ZERONE_DATA_DIR || path.join(os.homedir(), '.zerone'), 'memories', 'dreaming');
  if (!fs.existsSync(/* turbopackIgnore: true */ logDir)) fs.mkdirSync(/* turbopackIgnore: true */ logDir, { recursive: true });

  return {
    async save(result: DreamingResult): Promise<void> {
      const dateStr = formatAuditLocalDate(result.timestamp);
      const logPath = path.join(logDir, `${dateStr}.json`);
      let finalPath = logPath;
      let counter = 1;
      while (fs.existsSync(/* turbopackIgnore: true */ finalPath)) {
        finalPath = path.join(logDir, `${dateStr}_${counter}.json`);
        counter++;
      }
      fs.writeFileSync(/* turbopackIgnore: true */ finalPath, JSON.stringify(result, null, 2), 'utf-8');
      if (!fs.existsSync(/* turbopackIgnore: true */ logDir)) return;
      const files = fs.readdirSync(/* turbopackIgnore: true */ logDir);
      const cutoff = Date.now() - AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        try {
          const stats = fs.statSync(/* turbopackIgnore: true */ path.join(logDir, file));
          if (stats.mtime.getTime() < cutoff) fs.unlinkSync(/* turbopackIgnore: true */ path.join(logDir, file));
        } catch { /* ignore */ }
      }
    },
  };
}

export function formatAuditLocalDate(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp.split('T')[0] ?? timestamp;

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
