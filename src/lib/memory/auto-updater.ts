import type { MemoryProvider, QueryResult } from '@zerone-agent/open-agent-sdk';

export interface AutoUpdaterConfig {
  interval: number;
  memoryProvider: MemoryProvider;
  callAgent: (systemPrompt: string, userPrompt: string) => Promise<QueryResult | null>;
  getRecentMessages: (sessionId: string, limit: number) => Promise<Array<{ role: string; content: string }>>;
}

const TAG = '[memory-auto-updater]';
const DELAYED_UPDATE_MS = 10 * 60 * 1000;

const SYSTEM_PROMPT = `你是记忆管家。回顾最近的对话和当前记忆，判断是否需要更新。

规则：
- 添加前检查是否已有同类但不同的条目（如地点、偏好、技术栈等）
- 如果存在冲突信息，必须用 replace 更新，而非 add 新条目
- replace 的 old_text 必须与当前记忆中的条目文本完全一致（从快照中复制）
- 如果无法确定精确匹配，用 add 新条目 + remove 旧条目两步操作
- 只记录对后续对话有持续价值的信息，不要记录一次性的临时细节
- 无需更新时不调用任何工具`;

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
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _emitStatus: (event: { type: string; data: string }) => void,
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

      const userPrompt = buildUserPrompt(snapshot, recentMessages);
      const result = await this.config.callAgent(SYSTEM_PROMPT, userPrompt);

      if (!result) {
        console.log(TAG, 'agent call failed or returned null');
        return;
      }

      const toolCalls = extractMemoryToolCalls(result);
      console.log(TAG, 'agent completed', {
        sessionId,
        numTurns: result.num_turns,
        toolCallCount: toolCalls.length,
        reasoningLength: result.text.length,
      });

      if (toolCalls.length > 0) {
        console.log(TAG, 'memory updated', {
          sessionId,
          operations: toolCalls,
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(TAG, 'analysis failed', { sessionId, error: message });
    }
  }
}

function buildUserPrompt(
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

  return `当前记忆：
${snapshot}

最近对话：
${transcript}`;
}

function extractMemoryToolCalls(result: QueryResult): Array<{ name: string; action: string; target: string }> {
  const calls: Array<{ name: string; action: string; target: string }> = [];
  for (const msg of result.messages) {
    if (msg.type !== 'assistant') continue;
    const content = typeof msg.message.content === 'string' ? [] : msg.message.content;
    for (const block of content) {
      if (typeof block === 'object' && 'type' in block && block.type === 'tool_use' && block.name === 'Memory') {
        const input = (block as { input: Record<string, unknown> }).input;
        calls.push({
          name: 'Memory',
          action: String(input.action ?? ''),
          target: String(input.target ?? ''),
        });
      }
    }
  }
  return calls;
}
