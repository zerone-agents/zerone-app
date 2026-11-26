import type {
  DreamingConfig,
  DreamingResult,
  DreamAgentResult,
  ToolCallRecord,
} from './dream-types';
import { buildDreamingSystemPrompt, buildDreamingUserPrompt } from './dream-prompt';
import { formatMemoryRecordProjection } from '@/lib/memory/record-format';
import type { FileMemoryProvider } from '../memory/file-provider';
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
    const settings = this.config.prepareRun?.();
    if (options.abortSignal?.aborted) return null;
    const resumed = await this.config.resumePromotions?.() ?? [];
    const provider = this.config.memoryProvider as FileMemoryProvider;
    const workspaceGroups = provider.getAgentWorkspaceEntries();
    const workspaceEntries = (Array.isArray(workspaceGroups) ? workspaceGroups : []).flatMap((g) =>
      (g.entries ?? []).map((e) => ({ workspaceId: g.workspaceId, workDir: g.workDir, id: e.id, revision: e.revision, content: e.content })),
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

    const groupsToProcess = workspaceGroups.filter((group) => group.entries.length > 0);
    const passes: Array<typeof groupsToProcess[number] | undefined> = [...groupsToProcess, undefined];
    const passResults: Array<{ result: DreamAgentResult; workspace?: string }> = [];
    const candidates: typeof workspaceEntries = [];
    const promotions: ToolCallRecord[] = [];
    const cleanups = new Map<string, number>();
    for (const outcome of resumed) {
      if (outcome.status === 'completed') cleanups.set(outcome.workDir, (cleanups.get(outcome.workDir) ?? 0) + 1);
      promotions.push({
        pass: 'global', workspace: outcome.workDir, action: 'resume-promotion', target: 'memory',
        outcome: outcome.status === 'completed' ? 'succeeded' : 'rejected', ok: outcome.status === 'completed',
        message: outcome.status === 'rejected' ? outcome.reason : outcome.status,
      });
    }
    let totalEntries = workspaceEntries.length;
    let passError: string | undefined;

    try {
      for (const group of passes) {
        if (options.abortSignal?.aborted) throw options.abortSignal.reason;
        const memoryEntries = group ? [] : await provider.getAll('memory');
        const userEntries = group ? [] : await provider.getAll('user');
        const recentMessages = group ? [] : await this.config.getRecentMessages(20);
        if (!group) totalEntries += memoryEntries.length + userEntries.length;
        const render = (entries: typeof memoryEntries) => entries
          .map((entry) => formatMemoryRecordProjection(entry.content, entry.importance ?? 50, entry.updatedAt)).join('\n\n---\n\n');
        const emptyStats = { used: 0, limit: 0, percentage: 0 };
        const passWorkspaceSnapshot = group
          ? [`### ${group.workDir}`, group.entries.map((entry) => formatMemoryRecordProjection(entry.content, entry.importance ?? 50, entry.updatedAt)).join('\n\n---\n\n')].join('\n')
          : undefined;
        const promptInput = {
          systemPrompt: settings?.taskPrompt || this.config.systemPrompt,
          memorySnapshot: render(memoryEntries),
          userSnapshot: render(userEntries),
          workspaceSnapshot: passWorkspaceSnapshot,
          recentMessages: recentMessages.map((m) => `[${m.role}]: ${m.content}`).join('\n'),
          stats: { memory: group ? emptyStats : await provider.getStats('memory'),
            user: group ? emptyStats : await provider.getStats('user'),
            workspaces: group ? [workspaceStats.find((stat) => stat.workDir === group.workDir)!] : [] },
        };
        const result = await this.config.callAgent(
          buildDreamingSystemPrompt(promptInput) + (group
            ? '\nOptionally nominate existing records with cross-workspace value. Keep nominees intact. End with a JSON line {"nominate":["record-id"]}; use an empty array for none.'
            : '\nApprove only candidates with distinct durable value. Do not add those facts through Memory. End with a JSON line {"approve":[1]}; use an empty array for none.'),
          buildDreamingUserPrompt(promptInput) + '\n\n' + (group
            ? 'Workspace nomination choices: ' + JSON.stringify(group.entries.map(({ id, revision, content }) => ({ id, revision, content })))
            : 'Promotion candidates: ' + JSON.stringify(candidates.map(({ content }, index) => ({ number: index + 1, content })))),
          { ...options, model: settings?.model, ...(group ? { workspace: group.workDir } : {}) },
        );
        if (!result) throw new Error('Dreaming Agent 未生成结果');
        passResults.push({ result, workspace: group?.workDir });
        if (result.is_error) throw new Error(result.errors?.join('; ') || 'Dreaming model failed');
        if (options.abortSignal?.aborted) throw options.abortSignal.reason;
        if (group) {
          const nominated = new Set(readDecision(result.text, 'nominate'));
          candidates.push(...workspaceEntries.filter((entry) => entry.workDir === group.workDir && nominated.has(entry.id)));
        } else if (this.config.promote) {
          for (const approval of new Set(readDecision(result.text, 'approve'))) {
            if (options.abortSignal?.aborted) break;
            if (typeof approval !== 'number' || !Number.isInteger(approval)) continue;
            const candidate = candidates[approval - 1];
            if (!candidate) continue;
            const outcome = await this.config.promote({
              workspaceId: candidate.workspaceId, recordId: candidate.id, revision: candidate.revision,
            }, candidate.content);
            if (outcome.status === 'completed') cleanups.set(candidate.workDir, (cleanups.get(candidate.workDir) ?? 0) + 1);
            promotions.push({
              pass: 'global', workspace: candidate.workDir, action: 'promote', target: 'memory',
              outcome: outcome.status === 'completed' ? 'succeeded' : 'rejected', ok: outcome.status === 'completed',
              message: outcome.status === 'rejected' ? outcome.reason : outcome.status,
            });
          }
        }
      }
    } catch (error) {
      passError = error instanceof Error ? error.message : String(error);
    }

    const rawToolCalls = passResults.flatMap(({ result, workspace }) => extractToolCallResults(result, workspace));
    const analysisText = passResults.map(({ result }) => result.text?.trim() ?? '').filter(Boolean).join('\n\n');
    if (!analysisText && rawToolCalls.length === 0 && promotions.length === 0 && !passError) {
      console.warn(TAG, `${GLOBAL_AGENT_ID} Agent 返回空结果，不记录为成功`);
      return null;
    }

    const toolCalls = [...rawToolCalls, ...promotions];

    return {
      timestamp: new Date().toISOString(),
      agentId: GLOBAL_AGENT_ID,
      status: passError ? failureStatus(passError) : 'succeeded',
      error: passError,
      summary: {
        totalEntries,
        toolCallCount: toolCalls.length,
      },
      analysisText,
      toolCalls,
      promotedCleanups: [...cleanups].map(([workDir, removedCount]) => ({ workDir, removedCount })),
    };
  }

  private async saveFailure(startTime: number, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    const status = failureStatus(message);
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

}
function failureStatus(message: string): DreamingResult['status'] {
  return /system is sleeping|sleep-interrupted/i.test(message)
    ? 'sleep-interrupted'
    : /abort|timeout|timed out/i.test(message) ? 'timeout' : 'failed';
}
function readDecision(text: string, key: 'nominate' | 'approve'): unknown[] {
  try {
    const value: unknown = JSON.parse(text.trim().split('\n').at(-1) ?? '');
    if (!value || typeof value !== 'object' || !(key in value)) return [];
    const decision = (value as Record<string, unknown>)[key];
    return Array.isArray(decision) ? decision : [];
  } catch {
    return [];
  }
}
function extractToolCallResults(result: DreamAgentResult, workspace?: string): ToolCallRecord[] {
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

  for (const output of result.toolResults ?? []) {
    toolOutputs.set(output.tool_use_id, { output: output.output, isError: !!output.is_error });
  }

  for (const [id, { input }] of toolResults) {
    const output = toolOutputs.get(id);
    const action = String(input.action ?? '');
    const target = String(input.target ?? '');
    const contentValue = input.content;
    records.push({
      pass: workspace ? 'workspace' : 'global',
      workspace,
      outcome: !output ? 'missing' : output.isError ? 'rejected' : 'succeeded',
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
