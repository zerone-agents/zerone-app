import type { MemoryProvider } from '@zerone-agent/open-agent-sdk';

export interface AutoUpdaterConfig {
  interval: number;
  memoryProvider: MemoryProvider;
  callModel: (prompt: string) => Promise<string>;
  getRecentMessages: (sessionId: string, limit: number) => Promise<Array<{ role: string; content: string }>>;
}

interface MemoryOperation {
  action: 'add' | 'replace' | 'remove';
  target: 'memory' | 'user';
  content?: string;
  old_text?: string;
  new_text?: string;
  text?: string;
}

interface ModelResponse {
  operations: MemoryOperation[];
  reasoning: string;
}

const TAG = '[memory-auto-updater]';
const DELAYED_UPDATE_MS = 10 * 60 * 1000;

export class MemoryAutoUpdater {
  private sessionCounters: Map<string, number> = new Map();
  private delayedTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();

  constructor(private config: AutoUpdaterConfig) {}

  onUserMessage(sessionId: string): void {
    const current = this.sessionCounters.get(sessionId) ?? 0;
    const next = current + 1;
    this.sessionCounters.set(sessionId, next);
    console.log(TAG, 'onUserMessage', { sessionId, counter: next, interval: this.config.interval });
  }

  async checkAndUpdate(
    sessionId: string,
    agentName: string,
    emitStatus: (event: { type: string; data: string }) => void,
  ): Promise<void> {
    const counter = this.sessionCounters.get(sessionId) ?? 0;
    if (counter < this.config.interval) {
      console.log(TAG, 'check skipped', { sessionId, counter, interval: this.config.interval });
      this.scheduleDelayedUpdate(sessionId, agentName, emitStatus);
      return;
    }
    this.sessionCounters.set(sessionId, 0);
    this.cancelDelayedUpdate(sessionId);
    await this.performUpdate(sessionId, agentName, emitStatus);
  }

  private scheduleDelayedUpdate(
    sessionId: string,
    agentName: string,
    emitStatus: (event: { type: string; data: string }) => void,
  ): void {
    const existing = this.delayedTimers.get(sessionId);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(async () => {
      this.delayedTimers.delete(sessionId);
      const counter = this.sessionCounters.get(sessionId) ?? 0;
      if (counter >= this.config.interval) return;
      this.sessionCounters.set(sessionId, 0);
      console.log(TAG, 'delayed update triggered', { sessionId, counter });
      await this.performUpdate(sessionId, agentName, emitStatus);
    }, DELAYED_UPDATE_MS);

    this.delayedTimers.set(sessionId, timer);
    console.log(TAG, 'scheduled delayed update', { sessionId, delayMs: DELAYED_UPDATE_MS });
  }

  private cancelDelayedUpdate(sessionId: string): void {
    const timer = this.delayedTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.delayedTimers.delete(sessionId);
    }
  }

  private async performUpdate(
    sessionId: string,
    agentName: string,
    emitStatus: (event: { type: string; data: string }) => void,
  ): Promise<void> {
    try {
      const snapshot = await this.config.memoryProvider.renderSnapshot(agentName);
      const recentLimit = this.config.interval * 2 + 2;
      const recentMessages = await this.config.getRecentMessages(sessionId, recentLimit);

      console.log(TAG, 'triggering analysis', {
        sessionId,
        recentMessageCount: recentMessages.length,
        snapshotLength: snapshot.length,
      });

      const prompt = buildPrompt(snapshot, recentMessages);
      const rawResponse = await this.config.callModel(prompt);

      const { operations, reasoning } = parseResponse(rawResponse);

      console.log(TAG, 'model response', {
        operationCount: operations.length,
        reasoning: reasoning.slice(0, 200),
      });

      let succeeded = 0;
      let failed = 0;
      const targets = new Set<string>();

      for (const op of operations) {
        targets.add(op.target);
        try {
          const result = await executeOperation(this.config.memoryProvider, agentName, op);
          console.log(TAG, 'operation executed', {
            action: op.action,
            target: op.target,
            ok: result.ok,
            message: result.message,
          });
          if (result.ok) succeeded++;
          else failed++;
        } catch (err) {
          console.warn(TAG, 'operation failed', { action: op.action, target: op.target, error: String(err) });
          failed++;
        }
      }

      console.log(TAG, 'update complete', {
        sessionId,
        totalOps: operations.length,
        succeeded,
        failed,
        targets: [...targets],
      });

      if (succeeded > 0) {
        emitStatus({
          type: 'status',
          data: JSON.stringify({
            notification: true,
            title: 'Memory Updated',
            message: reasoning || `Updated ${succeeded} memory ${succeeded === 1 ? 'entry' : 'entries'}.`,
          }),
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(TAG, 'analysis failed', { sessionId, error: message });
    }
  }
}

// 构建给模型的提示词，包含当前记忆快照和最近的对话记录，引导模型分析需要进行的记忆更新操作
function buildPrompt(
  snapshot: string,
  recentMessages: Array<{ role: string; content: string }>,
): string {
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

  return `你是一个记忆管家。请回顾最近的对话和当前记忆，判断是否需要更新。

当前记忆：
${snapshot}

最近对话：
${transcript}

请分析：
1. 是否有新的重要信息需要 add？
2. 是否有过时的信息需要 replace？
3. 是否有不再相关的信息需要 remove？

重要规则：
- add 前必须检查当前记忆中是否有同类但不同的条目（如地点、偏好、技术栈等）
- 如果存在冲突信息，必须用 replace 更新，而非 add 新条目
- replace 的 old_text 必须与当前记忆中的条目文本完全一致（从快照中复制）
- 如果无法确定精确匹配，用 add 新条目 + remove 旧条目两步操作
- 只记录对后续对话有持续价值的信息，不要记录一次性的临时细节

返回 JSON 示例（无变更时 operations 为空数组）：
{
  "operations": [
    {"action": "add", "target": "memory", "content": "项目使用 Next.js 14"},
    {"action": "replace", "target": "user", "old_text": "喜欢简短回答", "new_text": "偏好详细解释"},
    {"action": "remove", "target": "memory", "text": "旧的废弃条目"}
  ],
  "reasoning": "用户本周切换了技术栈，新增了框架记录"
}

只返回 JSON，不要添加其他文本。`;
}

// 解析模型返回的文本，提取出记忆更新操作和模型的推理说明，进行基本的格式验证和清洗
function parseResponse(raw: string): ModelResponse {
  try {
    const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const parsed = JSON.parse(cleaned) as ModelResponse;
    if (!Array.isArray(parsed.operations)) {
      return { operations: [], reasoning: 'Invalid response format' };
    }
    return {
      operations: parsed.operations.filter(isValidOperation),
      reasoning: String(parsed.reasoning || ''),
    };
  } catch {
    console.warn(TAG, 'failed to parse model response as JSON', { raw: raw.slice(0, 200) });
    return { operations: [], reasoning: 'Parse error' };
  }
}

// 验证模型返回的操作对象是否符合预期的结构和内容要求，确保后续执行时的安全性和正确性
function isValidOperation(op: unknown): op is MemoryOperation {
  if (!op || typeof op !== 'object') return false;
  const o = op as Record<string, unknown>;
  if (!['add', 'replace', 'remove'].includes(o.action as string)) return false;
  if (!['memory', 'user'].includes(o.target as string)) return false;
  if (o.action === 'add' && typeof o.content !== 'string') return false;
  if (o.action === 'replace' && (typeof o.old_text !== 'string' || typeof o.new_text !== 'string')) return false;
  if (o.action === 'remove' && typeof o.text !== 'string') return false;
  return true;
}

// 根据模型返回的操作指令，调用 MemoryProvider 的相应方法执行记忆更新，并返回执行结果的状态和信息
async function executeOperation(
  provider: MemoryProvider,
  agentName: string,
  op: MemoryOperation,
): Promise<{ ok: boolean; message: string }> {
  switch (op.action) {
    case 'add':
      return provider.add(agentName, op.target, op.content!);
    case 'replace':
      return provider.replace(agentName, op.target, op.old_text!, op.new_text!);
    case 'remove':
      return provider.remove(agentName, op.target, op.text!);
    default:
      return { ok: false, message: `Unknown action: ${op.action}` };
  }
}
