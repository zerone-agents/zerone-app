import { createAgent, type Agent, type CreateMessageParams, type LLMProvider, type NormalizedContentBlock, type NormalizedMessageParam } from '@zerone-agent/agent-sdk';
import { installProviderTransportGuard, withGuardedOutboundFetch, withGuardedOutboundFetchStream, type OutboundGuard } from './outbound-fetch-guard';

export const TOOL_RESULT_UNKNOWN_PLACEHOLDER = '执行中断、结果未知、勿假设成功';

export interface MissingToolCall {
  id: string;
  name: string;
  input: unknown;
  sideEffect: boolean;
  requiresConfirmation: boolean;
    reason?: 'missing_result' | 'synthetic_abort' | 'ambiguous_pairing';
}

export interface ToolResultProjection {
  messages: NormalizedMessageParam[];
  missing: MissingToolCall[];
}

export interface ToolResultProjectionOptions {
  /** Fail-closed guard invoked before every outbound model request (may await fresh binding resolution). */
  beforeRequest?: OutboundGuard;
}

export class ToolResultProjectionBlockedError extends Error {
  readonly code: string;
  readonly missing: MissingToolCall[];
  constructor(missing: MissingToolCall[]) {
    const questions = missing.filter(item => item.requiresConfirmation);
    const code = questions.length > 0 ? 'ASK_USER_CONFIRMATION_REQUIRED' : 'SIDE_EFFECT_RESULT_UNKNOWN';
    const names = missing.map(item => item.name).join(', ');
    super(`${code}: uncertain tool results (${names}); manual verification required`);
    this.name = 'ToolResultProjectionBlockedError';
    this.code = code;
    this.missing = missing;
  }
}

/**
 * Read-only tools only. Unknown, MCP, shell, write and AskUserQuestion tools are
 * conservatively treated as requiring a real matching result before continuation.
 */
const READ_ONLY_TOOLS = new Set([
  'read', 'glob', 'grep', 'skill', 'todowrite', 'webfetch', 'websearch',
  'findtool', 'cronlist', 'memorysearch', 'sessionsearch',
]);

export function isSideEffectToolName(name: string): boolean {
  return !READ_ONLY_TOOLS.has(name.toLowerCase());
}

function blocksOf(message: NormalizedMessageParam): NormalizedContentBlock[] {
  return Array.isArray(message.content)
    ? message.content.filter((block): block is NormalizedContentBlock => !!block && typeof block === 'object')
    : [];
}

function resultText(block: NormalizedContentBlock): string {
  const content = (block as { content?: unknown }).content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(part => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        return (part as { text: string }).text;
      }
      return '';
    }).join('');
  }
  return '';
}

function declaredResultToolName(block: NormalizedContentBlock): string | undefined {
  const candidate = (block as { tool_name?: unknown; name?: unknown }).tool_name
    ?? (block as { name?: unknown }).name;
  return typeof candidate === 'string' && candidate.length > 0 ? candidate : undefined;
}

function isSyntheticAbortResult(block: NormalizedContentBlock): boolean {
  return resultText(block).includes('Tool execution aborted by user');
}

interface ToolResultEntry {
  block: NormalizedContentBlock;
  id: string;
  declaredName?: string;
  syntheticAbort: boolean;
}

/**
 * Project missing tool_result blocks onto a request copy only. Callers must not
 * write the returned array back to engine history or the durable store: real
 * late results then still win and placeholders never enter history or export.
 *
 * Pairing is strict by tool-use id + tool name/type. If one id is shared by
 * differently named calls and the result lacks a declared tool name, pairing is
 * ambiguous; every call sharing that id is treated as missing so a side-effect
 * call is never assumed to be the one that completed.
 */
export function projectMissingToolResults(messages: readonly NormalizedMessageParam[]): ToolResultProjection {
  const projected: NormalizedMessageParam[] = [];
  const missing: MissingToolCall[] = [];

  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    projected.push(message);
    if (message.role !== 'assistant') continue;

    const calls = blocksOf(message).flatMap(block => {
      if (block.type !== 'tool_use') return [];
      const use = block as unknown as { id?: unknown; name?: unknown; input?: unknown };
      if (typeof use.id !== 'string' || use.id.length === 0) return [];
      return [{
        id: use.id,
        name: typeof use.name === 'string' ? use.name : 'unknown',
        input: use.input,
      }];
    });
    if (calls.length === 0) continue;

    const results: ToolResultEntry[] = [];
    for (let j = i + 1; j < messages.length; j++) {
      const next = messages[j];
      if (next.role === 'assistant') break;
      if (next.role !== 'user') continue;
      for (const block of blocksOf(next)) {
        if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
          results.push({
            block,
            id: block.tool_use_id,
            declaredName: declaredResultToolName(block),
            syntheticAbort: isSyntheticAbortResult(block),
          });
        }
      }
    }

    const callsById = new Map<string, Array<{ id: string; name: string; input?: unknown }>>();
    for (const call of calls) {
      const id = call.id;
      const group = callsById.get(id) ?? [];
      group.push(call);
      callsById.set(id, group);
    }
    const resultsById = new Map<string, ToolResultEntry[]>();
    for (const result of results) {
      const group = resultsById.get(result.id) ?? [];
      group.push(result);
      resultsById.set(result.id, group);
    }

    const placeholders: Array<{ type: 'tool_result'; tool_use_id: string; content: string }> = [];
    for (const [id, idCalls] of callsById) {
      const idResults = resultsById.get(id) ?? [];
      const names = idCalls.map(call => call.name);
      const uniqueNames = new Set(names.map(name => name.toLowerCase()));
      const ambiguousMixedNames = uniqueNames.size > 1 && idResults.some(result => !result.declaredName);
      const sameName = uniqueNames.size <= 1;

      const usedResults = new Set<number>();
      for (let callIndex = 0; callIndex < idCalls.length; callIndex++) {
        const call = idCalls[callIndex];
        const name = names[callIndex];
        const normalizedName = name.toLowerCase();
        const requiresConfirmation = normalizedName === 'askuserquestion';
        const sideEffect = isSideEffectToolName(name) || requiresConfirmation;

        let matchedIndex = -1;
        if (!ambiguousMixedNames) {
          // A result that explicitly declares its tool name must match it.
          const matchingResults = idResults
            .map((entry, index) => ({ entry, index }))
            .filter(({ entry, index }) => !usedResults.has(index) && (
              entry.declaredName
                ? entry.declaredName.toLowerCase() === normalizedName
                : sameName
            ));
          matchedIndex = matchingResults[callIndex]?.index
            ?? matchingResults.find(({ index }) => !usedResults.has(index))?.index
            ?? -1;
          // For same-name duplicate ids, occurrence pairing is deterministic.
          if (sameName && !idResults.some(entry => entry.declaredName) && callIndex < idResults.length && !usedResults.has(callIndex)) {
            matchedIndex = callIndex;
          }
        }

        let reason: MissingToolCall['reason'] = 'missing_result';
        if (matchedIndex >= 0) {
          usedResults.add(matchedIndex);
          const result = idResults[matchedIndex];
          if (!result.syntheticAbort) continue;
          // Synthetic "Tool execution aborted by user" is not proof of success.
          // Side-effecting calls block manual resume; read-only calls get the
          // unknown placeholder instead of treating abort text as a result.
          reason = 'synthetic_abort';
        } else if (ambiguousMixedNames) {
          reason = 'ambiguous_pairing';
        }

        missing.push({ id, name, input: call.input, sideEffect, requiresConfirmation, reason });
        placeholders.push({
          type: 'tool_result',
          tool_use_id: id,
          content: requiresConfirmation
            ? `${TOOL_RESULT_UNKNOWN_PLACEHOLDER}。工具 ${name} 的交互结果未持久化，必须重新向用户确认后再继续，禁止自动续跑。`
            : sideEffect
              ? `${TOOL_RESULT_UNKNOWN_PLACEHOLDER}。工具 ${name} 的结果未持久化或配对不明确且可能产生外部副作用；必须人工核验实际结果，禁止自动重放或假设成功。`
              : `${TOOL_RESULT_UNKNOWN_PLACEHOLDER}。工具 ${name} 的结果未持久化；请勿假设其成功，仅在确认安全且不重复外部写入的前提下继续。`,
        });
      }
    }
    if (placeholders.length) {
      projected.push({ role: 'user', content: placeholders });
    }
  }

  return { messages: projected.length ? projected : [...messages], missing };
}

/** Throws if a request still contains an unresolved blocking tool call. */
export function assertToolResultProjectionSafe(messages: readonly NormalizedMessageParam[]): ToolResultProjection {
  const projection = projectMissingToolResults(messages);
  const blocking = projection.missing.filter(item => item.sideEffect || item.requiresConfirmation);
  if (blocking.length > 0) throw new ToolResultProjectionBlockedError(blocking);
  return projection;
}

/** Wrap the per-agent LLM provider so every outbound request gets a fresh projection. */
export function wrapProviderWithToolResultProjection(
  provider: LLMProvider,
  options: ToolResultProjectionOptions = {},
): LLMProvider {
  installProviderTransportGuard(provider);
  const project = (params: CreateMessageParams): CreateMessageParams => {
    const { messages } = assertToolResultProjectionSafe(params.messages);
    return { ...params, messages };
  };
  return new Proxy(provider, {
    get(target, prop, receiver) {
      if (prop === 'createMessage') {
        return (params: CreateMessageParams) => (async () => {
          await options.beforeRequest?.();
          const projected = project(params);
          return withGuardedOutboundFetch(
            () => options.beforeRequest?.(),
            () => target.createMessage(projected),
          );
        })();
      }
      if (prop === 'createMessageStream') {
        if (!target.createMessageStream) return undefined;
        return (params: CreateMessageParams) => (async function* () {
          await options.beforeRequest?.();
          const projected = project(params);
          yield* withGuardedOutboundFetchStream(
            () => options.beforeRequest?.(),
            () => target.createMessageStream!(projected),
          );
        })();
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** Wrap a provider with a synchronous pre-request guard only (no projection). */
export function wrapProviderWithRequestGuard(
  provider: LLMProvider,
  beforeRequest?: OutboundGuard,
): LLMProvider {
  installProviderTransportGuard(provider);
  return new Proxy(provider, {
    get(target, prop, receiver) {
      if (prop === 'createMessage') {
        return (params: CreateMessageParams) => (async () => {
          await beforeRequest?.();
          return withGuardedOutboundFetch(
            () => beforeRequest?.(),
            () => target.createMessage(params),
          );
        })();
      }
      if (prop === 'createMessageStream') {
        if (!target.createMessageStream) return undefined;
        return (params: CreateMessageParams) => (async function* () {
          await beforeRequest?.();
          yield* withGuardedOutboundFetchStream(
            () => beforeRequest?.(),
            () => target.createMessageStream!(params),
          );
        })();
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** Install a fail-closed guard before every outbound model request on one agent. */
export function installRequestGuard(agent: Agent, beforeRequest: OutboundGuard): boolean {
  const holder = agent as unknown as { provider?: LLMProvider; __requestGuardInstalled?: boolean };
  if (holder.__requestGuardInstalled) return true;
  if (!holder.provider) return false;
  try {
    const original = holder.provider;
    holder.provider = wrapProviderWithRequestGuard(original, beforeRequest);
    if (holder.provider === original) return false;
    holder.__requestGuardInstalled = true;
    return true;
  } catch {
    return false;
  }
}

/**
 * SDK 4.3.0 keeps Agent.provider private in TypeScript but buildRuntime reads the
 * instance field for each query. Wrapping this one agent's provider leaves engine
 * history, CommittedMessageIndex and persisted checkpoints completely untouched.
 */
export function installToolResultProjection(agent: Agent, options: ToolResultProjectionOptions = {}): boolean {
  const holder = agent as unknown as { provider?: LLMProvider; __toolResultProjectionInstalled?: boolean };
  if (holder.__toolResultProjectionInstalled) return true;
  if (!holder.provider) return false;
  try {
    const original = holder.provider;
    const wrapped = wrapProviderWithToolResultProjection(original, options);
    holder.provider = wrapped;
    if (holder.provider === original) return false;
    holder.__toolResultProjectionInstalled = true;
    return true;
  } catch {
    return false;
  }
}

/**
 * Fail-closed preflight used by the continuation route before creating any
 * claim/child. If the wrapper cannot be installed on a real Agent instance,
 * callers return a stable 503 instead of silently running unprojected.
 */
export function canInstallToolResultProjection(): boolean {
  try {
    const probe = createAgent({
      apiType: 'openai-completions',
      model: 'projection-probe',
      apiKey: 'probe',
      baseURL: 'http://127.0.0.1:1',
      settingSources: [],
      autoDiscoverSkills: false,
      enableFileRevert: false,
      persistSession: false,
      permissionMode: 'bypassPermissions',
    });
    const installed = installToolResultProjection(probe);
    void probe.close().catch(() => {});
    return installed;
  } catch {
    return false;
  }
}
