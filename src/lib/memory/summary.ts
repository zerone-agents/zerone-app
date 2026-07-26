import type { QueryResult, ToolDefinition } from '@zerone-agent/open-agent-sdk';
import type { ChatSession } from '@/types';
import type { FileMemoryProvider } from './file-provider';
import { getDb } from '@/lib/db';
import fs from 'fs';
import os from 'os';
import path from 'path';

export interface SummaryConfig {
  intervalMs: number;
  inactivityThresholdMs: number;
  memoryProvider: FileMemoryProvider;
  tools: ToolDefinition[];
  getSessions: () => ChatSession[];
  getLatestMessage: (sessionId: string) => { createdAt: string } | undefined;
  getRecentMessages: (sessionId: string, afterTime: string) => Promise<Array<{ role: string; content: string }>>;
  callAgent: (
    systemPrompt: string,
    userPrompt: string,
    context: { tools: ToolDefinition[]; allowedTools: string[] },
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

function buildSystemPrompt(workspaceSnapshot: string): string {
  return `你是工作区记忆整理助手。你的任务是在会话沉寂后，回顾该会话自上次总结以来的新消息，并决定是否需要更新该会话关联工作区目录下的 workspace 记忆。

## 当前工作区记忆

# Workspace Memory

${workspaceSnapshot || '(empty)'}

## 工作原则

1. 只能操作 target=workspace；禁止修改 memory（全局长期记忆）和 user（用户画像）。
2. 先读取上方工作区记忆，再读取用户提示中的新消息。
3. 判断新消息中是否包含对该工作区有长期价值的信息（本地配置、目录约定、构建/测试/运行命令、项目特有决策、未沉淀为通用规则的经验）。
4. 不要记录：一次性操作、闲聊、已解决且无需回顾的细节、不确定的猜测、跨项目通用事实、用户个人偏好。
5. 如果新消息没有带来值得记录的内容，直接结束，不要调用任何工具。
6. 发现既有条目过时、错误、重复或与新消息矛盾时，优先更新（replace）或删除（remove）；不要为了回避旧条目而总是新增（add）。
7. 所有 workspace 记忆的更新必须使用 Memory 工具完成，并严格遵循该工具描述中的操作说明。

## 可选工具

- 如需跨会话或更早历史来确认事实，可使用 SessionSearch 工具。
- 更新或删除工作区记忆前，使用 MemorySearch 获取 record_id 与 revision，再通过 Memory 更新或删除。

## 输出

- 调用 Memory 工具完成更新后，返回一句简短总结（中文），说明本次更新/无更新。
- 如果无需更新，直接回复“无需更新”并结束。`;
}

function buildUserPrompt(workingDir: string, transcript: string): string {
  return `工作区目录：${workingDir}

自上次总结以来的新消息：
${transcript}

请基于系统提示词中的工作区记忆和上述新消息，评估是否需要更新工作区记忆。发现过时、错误、重复或矛盾的既有记忆时，优先 replace 或 remove，不要总是 add。仅使用 target=workspace 的 Memory 工具写入；如需参考历史，可使用 SessionSearch；更新或删除前，使用 MemorySearch 获取记录标识与版本。`;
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
    console.log(TAG, 'started', { intervalMs: this.config.intervalMs, inactivityThresholdMs: this.config.inactivityThresholdMs });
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
    console.log(TAG, 'tick');
    const now = Date.now();
    const sessions = this.config.getSessions();

    for (const session of sessions) {
      if (!session.is_user_bound || !session.working_directory) continue;

      const latest = this.config.getLatestMessage(session.id);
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
        const systemPrompt = buildSystemPrompt(workspaceSnapshot);
        const userPrompt = buildUserPrompt(workDir, transcript);

        console.log(TAG, 'prompt', {
          sessionId: session.id,
          systemPrompt: systemPrompt.slice(0, 2000),
          userPrompt: userPrompt.slice(0, 2000),
        });

        const result = await this.callAgentWithRetry(systemPrompt, userPrompt, abortSignal);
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
        console.log(TAG, 'summarized', {
          sessionId: session.id,
          text: result.text?.slice(0, 200),
          toolCalls,
          messages: result.messages?.map((m) => ({
            type: m.type,
            role: (m.message as { role?: string }).role,
            content: typeof m.message.content === 'string' ? m.message.content.slice(0, 500) : JSON.stringify(m.message.content).slice(0, 500),
          })),
          upToTime,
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

  private async callAgentWithRetry(systemPrompt: string, userPrompt: string, abortSignal: AbortSignal): Promise<QueryResult | null> {
    const toolNames = this.config.tools.map((t) => t.name);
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
        }, { abortSignal });
        if (result) {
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
      console.log('[SummaryAudit] 日志已保存:', filePath);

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
