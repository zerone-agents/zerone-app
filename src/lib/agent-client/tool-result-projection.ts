import type { Agent, CreateMessageParams, LLMProvider, NormalizedContentBlock, NormalizedMessageParam } from '@zerone-agent/agent-sdk';

export const TOOL_RESULT_UNKNOWN_PLACEHOLDER = '执行中断、结果未知、勿假设成功';

export interface MissingToolCall {
  id: string;
  name: string;
  input: unknown;
  sideEffect: boolean;
}

export interface ToolResultProjection {
  messages: NormalizedMessageParam[];
  missing: MissingToolCall[];
}

/**
 * Read-only tools only. Unknown, MCP, shell and write tools are conservatively
 * treated as externally side-effecting when their result was never persisted.
 */
const READ_ONLY_TOOLS = new Set([
  'read', 'glob', 'grep', 'skill', 'todowrite', 'webfetch', 'websearch',
  'findtool', 'askuserquestion', 'cronlist', 'memorysearch', 'sessionsearch',
]);

export function isSideEffectToolName(name: string): boolean {
  return !READ_ONLY_TOOLS.has(name.toLowerCase());
}

function blocksOf(message: NormalizedMessageParam): NormalizedContentBlock[] {
  return Array.isArray(message.content)
    ? message.content.filter((block): block is NormalizedContentBlock => !!block && typeof block === 'object')
    : [];
}

/**
 * Project missing tool_result blocks onto a request copy only. Callers must not
 * write the returned array back to engine history or the durable store: real
 * late results then still win and placeholders never enter history or export.
 * Pairing counts occurrences per assistant turn (not a Set) to handle repeated IDs.
 */
export function projectMissingToolResults(messages: readonly NormalizedMessageParam[]): ToolResultProjection {
  const projected: NormalizedMessageParam[] = [];
  const missing: MissingToolCall[] = [];

  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    projected.push(message);
    if (message.role !== 'assistant') continue;

    const calls = blocksOf(message).flatMap(block =>
      block.type === 'tool_use' && typeof block.id === 'string' && block.id.length > 0 ? [block] : [],
    );
    if (calls.length === 0) continue;

    const answeredCounts = new Map<string, number>();
    for (let j = i + 1; j < messages.length; j++) {
      const next = messages[j];
      if (next.role === 'assistant') break;
      if (next.role !== 'user') continue;
      for (const block of blocksOf(next)) {
        if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
          answeredCounts.set(block.tool_use_id, (answeredCounts.get(block.tool_use_id) ?? 0) + 1);
        }
      }
    }

    const occurrence = new Map<string, number>();
    const placeholders: Array<{ type: 'tool_result'; tool_use_id: string; content: string }> = [];
    for (const call of calls) {
      const seen = (occurrence.get(call.id) ?? 0) + 1;
      occurrence.set(call.id, seen);
      if (seen <= (answeredCounts.get(call.id) ?? 0)) continue;
      const name = typeof call.name === 'string' ? call.name : 'unknown';
      const sideEffect = isSideEffectToolName(name);
      missing.push({ id: call.id, name, input: call.input, sideEffect });
      placeholders.push({
        type: 'tool_result',
        tool_use_id: call.id,
        content: sideEffect
          ? `${TOOL_RESULT_UNKNOWN_PLACEHOLDER}。工具 ${name} 的结果未持久化且可能产生外部副作用；必须人工核验实际结果，禁止自动重放或假设成功。`
          : `${TOOL_RESULT_UNKNOWN_PLACEHOLDER}。工具 ${name} 的结果未持久化；请勿假设其成功，仅在确认安全且不重复外部写入的前提下继续。`,
      });
    }
    if (placeholders.length) {
      projected.push({ role: 'user', content: placeholders });
    }
  }

  return { messages: projected.length ? projected : [...messages], missing };
}

/** Wrap the per-agent LLM provider so every outbound request gets a fresh projection. */
export function wrapProviderWithToolResultProjection(provider: LLMProvider): LLMProvider {
  const project = (params: CreateMessageParams): CreateMessageParams => {
    const { messages } = projectMissingToolResults(params.messages);
    return { ...params, messages };
  };
  return new Proxy(provider, {
    get(target, prop, receiver) {
      if (prop === 'createMessage') {
        return (params: CreateMessageParams) => target.createMessage(project(params));
      }
      if (prop === 'createMessageStream') {
        if (!target.createMessageStream) return undefined;
        return (params: CreateMessageParams) => target.createMessageStream!(project(params));
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * SDK 4.3.0 keeps Agent.provider private in TypeScript but buildRuntime reads the
 * instance field for each query. Wrapping this one agent's provider leaves engine
 * history, CommittedMessageIndex and persisted checkpoints completely untouched.
 */
export function installToolResultProjection(agent: Agent): boolean {
  const holder = agent as unknown as { provider?: LLMProvider; __toolResultProjectionInstalled?: boolean };
  if (!holder.provider || holder.__toolResultProjectionInstalled) return false;
  holder.provider = wrapProviderWithToolResultProjection(holder.provider);
  holder.__toolResultProjectionInstalled = true;
  return true;
}
