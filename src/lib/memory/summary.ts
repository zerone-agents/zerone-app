import type { QueryResult, ToolDefinition } from '@zerone-agent/agent-sdk';
import type { ChatSession } from '@/types';
import type { FileMemoryProvider } from './file-provider';
import { getDb } from '@/lib/db';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { ResolvedProvider } from '../provider-resolver';
import { SUMMARY_TASK_DEFAULT } from './task-defaults';

export interface SummaryConfig {
  intervalMs: number;
  inactivityThresholdMs: number;
  memoryProvider: FileMemoryProvider;
  tools: ToolDefinition[];
  prepareRun?: () => { taskPrompt: string; model?: ResolvedProvider };
  getSessions: () => ChatSession[];
  getLatestMessage: (sessionId: string) => { createdAt: string } | undefined | Promise<{ createdAt: string } | undefined>;
  getRecentMessages: (sessionId: string, afterTime: string) => Promise<Array<{ role: string; content: string }>>;
  callAgent: (
    systemPrompt: string,
    userPrompt: string,
    context: { tools: ToolDefinition[]; allowedTools: string[]; workspace: string; sessionId: string; model?: ResolvedProvider },
    options?: { abortSignal?: AbortSignal },
  ) => Promise<QueryResult | null>;
}

const TAG = '[memory-summary]';
const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 2000;
const AUDIT_RETENTION_DAYS = 30;

interface SummaryAuditRecord {
  timestamp: string;
  sessionId: string;
  workingDirectory: string;
  summarizedThrough: string;
  status: 'succeeded' | 'failed' | 'sleep-interrupted';
  analysisText: string;
  toolCalls: Array<{ name: string; action?: string; target?: string; ok: boolean; message?: string }>;
  durationMs: number;
  error?: string;
}

const SUMMARY_RECORD_RULE = 'Write one independently retrievable fact per record, in 1–3 sentences and no more than 500 weighted characters (ASCII 1, other Unicode 2). Do not write a report or merge unrelated topics.';

export function buildSummarySystemPrompt(workspaceSnapshot: string, taskPrompt = ''): string {
  return `Evaluate new messages since the last summary for this workspace. The following fixed rules override task instructions:

- Write only to the bound workspace. Do not modify global memory or user preferences.
- Read the current records and new messages first. Only store confirmed, durable, workspace-specific facts that will change future work. Skip temporary details, speculation, generic knowledge and paraphrases.
- ${SUMMARY_RECORD_RULE} Omit PRs, commits, tags, or dates unless needed as stable identifiers.
- Use MemorySearch for the record ID and revision before replacing or removing a record. Use Memory for writes. Use SessionSearch only if needed to verify a fact.
- Update existing records rather than adding duplicates. If no change is worthwhile, do not call write tools. Return a brief result.

Task instructions:
${taskPrompt.trim() || SUMMARY_TASK_DEFAULT}

# Workspace Memory
${workspaceSnapshot || '(empty)'}`;
}

export function buildSummaryUserPrompt(workingDir: string, transcript: string): string {
  return `Workspace directory: ${workingDir}

New messages since the last summary:
${transcript}

${SUMMARY_RECORD_RULE}`;
}

export class MemorySummary {
  private timer: ReturnType<typeof setInterval> | null = null;
  private isRunning = false;
  private systemSleeping = false;
  private resumePending = false;
  private activeController: AbortController | null = null;
  private readonly auditLogger = createSummaryAuditLogger();

  constructor(private config: SummaryConfig) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.config.intervalMs);
  }

  async reconcileAfterStartup(): Promise<void> {
    if (!this.isRunning && !this.systemSleeping) await this.tick();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.activeController?.abort(new Error('Memory summary scheduler stopped'));
    this.activeController = null;
  }

  async suspendForSystemSleep(): Promise<void> {
    this.systemSleeping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.activeController?.abort(new Error('Memory summary interrupted because the system is sleeping'));
  }

  async resumeFromSystemSleep(): Promise<void> {
    if (!this.systemSleeping) return;
    this.systemSleeping = false;
    if (!this.timer) this.start();
    this.resumePending = true;
    if (!this.isRunning) {
      this.resumePending = false;
      await this.tick();
    }
  }

  destroy(): void {
    this.stop();
  }

  private async tick(): Promise<void> {
    if (this.isRunning || this.systemSleeping) return;
    this.isRunning = true;
    const controller = new AbortController();
    this.activeController = controller;
    try {
    const now = Date.now();
    const sessions = this.config.getSessions();

    for (const session of sessions) {
      if (!session.is_user_bound || !session.working_directory) continue;

      const latest = await this.config.getLatestMessage(session.id);
      if (!latest) continue;

      const lastActiveAt = new Date(latest.createdAt).getTime();
      if (Number.isNaN(lastActiveAt)) continue;

      if (now - lastActiveAt < this.config.inactivityThresholdMs) {
        continue;
      }

      const afterTime = this.getCheckpoint(session.id) ?? new Date(0).toISOString();
      const upToTime = new Date(now - this.config.inactivityThresholdMs).toISOString();
      if (this.systemSleeping) break;
      const summarized = await this.summarizeSession(session, afterTime, upToTime, controller.signal);
      if (summarized) this.setCheckpoint(session.id, upToTime);
    }
    } finally {
      this.isRunning = false;
      if (this.activeController === controller) this.activeController = null;
      if (this.resumePending && !this.systemSleeping) {
        this.resumePending = false;
        void this.tick();
      }
    }
  }

  private async summarizeSession(
    session: ChatSession,
    afterTime: string,
    upToTime: string,
    abortSignal: AbortSignal,
  ): Promise<boolean> {
    const startTime = Date.now();
    try {
      const recentMessages = await this.config.getRecentMessages(session.id, afterTime);
      if (recentMessages.length === 0) {
        return true;
      }
      const settings = this.config.prepareRun?.();

      const transcript = recentMessages
        .map((m) => {
          const label = m.role === 'user' ? 'Human' : 'Assistant';
          let content = m.content;
          if (m.role === 'assistant' && content.startsWith('[')) {
            try {
              const blocks = JSON.parse(content);
              const parts: string[] = [];
              for (const b of blocks) {
                if (b.type === 'text' && b.text) parts.push(b.text);
              }
              content = parts.length > 0 ? parts.join('\n') : '(assistant used tools)';
            } catch { /* not JSON, use as-is */ }
          }
          return `${label}: ${content}`;
        })
        .join('\n');

      const workDir = session.working_directory!;
      this.config.memoryProvider.setWorkspaceDir(workDir);
      try {
        const workspaceSnapshot = this.config.memoryProvider.renderWorkspaceSnapshot();
        const systemPrompt = buildSummarySystemPrompt(workspaceSnapshot, settings?.taskPrompt);
        const userPrompt = buildSummaryUserPrompt(workDir, transcript);

        const result = await this.callAgentWithRetry(systemPrompt, userPrompt, workDir, abortSignal, session.id, settings?.model);
        if (!result) {
          await this.auditLogger.save({
            timestamp: new Date().toISOString(),
            sessionId: session.id,
            workingDirectory: workDir,
            summarizedThrough: upToTime,
            status: this.systemSleeping || abortSignal.aborted ? 'sleep-interrupted' : 'failed',
            analysisText: '',
            toolCalls: [],
            durationMs: Date.now() - startTime,
            error: abortSignal.aborted
              ? formatError(abortSignal.reason)
              : 'Memory Summary Agent 调用未生成结果。',
          });
          console.warn(TAG, 'summarize failed after retries', { sessionId: session.id });
          return false;
        }

        const toolCalls = extractToolCalls(result);
        await this.auditLogger.save({
          timestamp: new Date().toISOString(),
          sessionId: session.id,
          workingDirectory: workDir,
          summarizedThrough: upToTime,
          status: 'succeeded',
          analysisText: result.text.trim(),
          toolCalls: toolCalls.map((call) => ({
            name: call.name,
            action: typeof call.input.action === 'string' ? call.input.action : undefined,
            target: typeof call.input.target === 'string' ? call.input.target : undefined,
            ok: !call.isError,
            message: call.output,
          })),
          durationMs: Date.now() - startTime,
        });
      } finally {
        this.config.memoryProvider.setWorkspaceDir(undefined);
      }
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      try {
        await this.auditLogger.save({
          timestamp: new Date().toISOString(),
          sessionId: session.id,
          workingDirectory: session.working_directory!,
          summarizedThrough: upToTime,
          status: this.systemSleeping || abortSignal.aborted ? 'sleep-interrupted' : 'failed',
          analysisText: '',
          toolCalls: [],
          durationMs: Date.now() - startTime,
          error: message,
        });
      } catch (auditError) {
        console.warn(TAG, 'failed to save summary failure audit', auditError);
      }
      console.warn(TAG, 'summarize session failed', { sessionId: session.id, error: message });
      return false;
    }
  }

  private getCheckpoint(sessionId: string): string | undefined {
    const row = getDb().prepare('SELECT summarized_through FROM memory_summary_checkpoints WHERE session_id = ?').get(sessionId) as { summarized_through: string } | undefined;
    return row?.summarized_through;
  }

  private setCheckpoint(sessionId: string, summarizedThrough: string): void {
    getDb().prepare(`INSERT INTO memory_summary_checkpoints (session_id, summarized_through, updated_at)
      VALUES (?, ?, datetime('now')) ON CONFLICT(session_id) DO UPDATE SET summarized_through = excluded.summarized_through, updated_at = datetime('now')`)
      .run(sessionId, summarizedThrough);
  }

  private async callAgentWithRetry(systemPrompt: string, userPrompt: string, workspace: string, abortSignal: AbortSignal, sessionId: string, model?: ResolvedProvider): Promise<QueryResult | null> {
    const toolNames = ['Memory', 'MemorySearch', ...this.config.tools.map((t) => t.name)];
    if (!toolNames.includes('Memory') || !toolNames.includes('MemorySearch') || !toolNames.includes('SessionSearch')) {
      console.error(TAG, 'Missing required tools: Memory, MemorySearch, and SessionSearch. Refusing to summarize.');
      return null;
    }

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      if (this.systemSleeping || abortSignal.aborted) return null;
      try {
        const result = await this.config.callAgent(systemPrompt, userPrompt, {
          tools: this.config.tools,
          allowedTools: toolNames,
          workspace,
          sessionId,
          model,
        }, { abortSignal });
        if (result) {
          if (result.is_error) throw new Error(result.errors?.join('; ') || 'Memory summary model failed');
          const hasAnalysis = result.text.trim().length > 0;
          const hasToolCalls = extractToolCalls(result).length > 0;
          if (hasAnalysis || hasToolCalls) return result;
          console.warn(TAG, 'call agent returned an empty result', { attempt });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.warn(TAG, 'call agent attempt failed', { attempt, error: message });
      }
      if (attempt < MAX_RETRIES && !this.systemSleeping && !abortSignal.aborted) {
        await sleep(RETRY_DELAY_MS, abortSignal);
      }
    }
    return null;
  }
}

function createSummaryAuditLogger() {
  const logDir = path.join(process.env.ZERONE_DATA_DIR || path.join(os.homedir(), '.zerone'), 'memories', 'summary');
  if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });

  return {
    async save(record: SummaryAuditRecord): Promise<void> {
      const date = new Date(record.timestamp);
      const dateStr = Number.isNaN(date.getTime())
        ? record.timestamp.split('T')[0]
        : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      let filePath = path.join(logDir, `${dateStr}.json`);
      let counter = 1;
      while (fs.existsSync(filePath)) {
        filePath = path.join(logDir, `${dateStr}_${counter}.json`);
        counter++;
      }
      fs.writeFileSync(filePath, JSON.stringify(record, null, 2), 'utf-8');

      const cutoff = Date.now() - AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
      for (const file of fs.readdirSync(logDir)) {
        if (!file.endsWith('.json')) continue;
        try {
          if (fs.statSync(path.join(logDir, file)).mtime.getTime() < cutoff) fs.unlinkSync(path.join(logDir, file));
        } catch { /* Ignore an audit file that disappears during cleanup. */ }
      }
    },
  };
}

function sleep(ms: number, abortSignal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    abortSignal?.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function extractToolCalls(result: QueryResult): Array<{ id: string; name: string; input: Record<string, unknown>; output?: string; isError?: boolean }> {
  const calls = new Map<string, { id: string; name: string; input: Record<string, unknown> }>();

  for (const msg of result.messages ?? []) {
    if (msg.type !== 'assistant') continue;
    const content = typeof msg.message.content === 'string' ? [] : (msg.message.content as Array<unknown>);
    for (const block of content) {
      if (typeof block === 'object' && block !== null && 'type' in block && (block as { type: string }).type === 'tool_use') {
        const typed = block as unknown as { id: string; name: string; input: Record<string, unknown> };
        calls.set(typed.id, { id: typed.id, name: typed.name, input: typed.input });
      }
    }
  }

  const outputs = new Map<string, { output: string; isError: boolean }>();
  for (const msg of result.messages ?? []) {
    if (msg.type !== 'user') continue;
    const content = typeof msg.message.content === 'string' ? [] : (msg.message.content as Array<unknown>);
    for (const block of content) {
      if (typeof block === 'object' && block !== null && 'type' in block && (block as { type: string }).type === 'tool_result') {
        const typed = block as { tool_use_id?: string; content?: string | Array<unknown>; is_error?: boolean };
        if (typed.tool_use_id) {
          const output = typeof typed.content === 'string' ? typed.content : JSON.stringify(typed.content);
          outputs.set(typed.tool_use_id, { output, isError: !!typed.is_error });
        }
      }
    }
  }

  return Array.from(calls.values()).map((call) => {
    const out = outputs.get(call.id);
    return { ...call, output: out?.output, isError: out?.isError };
  });
}
