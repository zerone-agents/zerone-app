/* eslint-disable @typescript-eslint/no-explicit-any */
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Scope one synchronous pre-request check to one provider invocation. Unlike
 * the previous temporary global-fetch replacement, this NEVER mutates
 * `globalThis.fetch` and is attached to the concrete provider transport below:
 *
 * - Anthropic SDK saves `this.fetch` in its client constructor. Patching only
 *   globalThis.fetch therefore misses both initial and 429-internal retry calls.
 *   We wrap that client instance's own `fetch` property so every HTTP request,
 *   including @anthropic-ai/sdk's internal retries, runs the guard first.
 * - OpenAIProvider calls bare module-level `fetch`. We supply equivalent
 *   createMessage/createMessageStream implementations bound to this provider
 *   object that route EVERY request (including image fallback) through the
 *   scoped guarded transport fetch.
 */
export type OutboundGuard = () => void | Promise<void>;

const scopeStorage = new AsyncLocalStorage<OutboundGuard>();

type FetchFn = (input: any, init?: any) => Promise<Response>;

async function scopedFetch(input: any, init?: any): Promise<Response> {
  // Persisted-state/binding check before every actual HTTP request, including
  // SDK-internal fallback/retry requests. The guard may await a fresh skill
  // resolution so unchanged version state is cached and changes block pre-fetch.
  const guard = scopeStorage.getStore();
  if (guard) await guard();
  return globalThis.fetch(input, init);
}

function applyOpenAIThinking(body: Record<string, any>, thinking: any): void {
  if (thinking?.type !== 'enabled' && thinking?.type !== 'disabled') return;
  const enableThinking = thinking.type === 'enabled';
  body.enable_thinking = enableThinking;
  body.chat_template_kwargs = { enable_thinking: enableThinking };
}

function applyOpenAIReasoning(body: Record<string, any>, effort: unknown, thinking: any): void {
  if (!effort) return;
  body.reasoning_effort = thinking?.type === 'disabled' ? 'none' : effort;
}

const STREAM_IDLE_TIMEOUT_MS = 120_000;
async function* parseSSEStream(
  response: Response,
  signal: AbortSignal | undefined,
  onParseError?: (raw: string, err: unknown) => void,
  state?: { sawDone: boolean },
): AsyncGenerator<any> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      if (signal?.aborted) break;
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      const readResult: any = await Promise.race([
        reader.read(),
        new Promise(resolve => {
          idleTimer = setTimeout(() => resolve({ done: true, value: undefined }), STREAM_IDLE_TIMEOUT_MS);
          signal?.addEventListener('abort', () => {
            if (idleTimer) clearTimeout(idleTimer);
            resolve({ done: true, value: undefined });
          }, { once: true });
        }),
      ]);
      if (idleTimer) clearTimeout(idleTimer);
      if (readResult.done) break;
      if (!readResult.value) break;
      buffer += decoder.decode(readResult.value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data: ')) continue;
        const data = trimmed.slice(6);
        if (data === '[DONE]') {
          if (state) state.sawDone = true;
          return;
        }
        try {
          yield JSON.parse(data);
        } catch (error) {
          onParseError?.(data, error);
        }
      }
    }
  } finally {
    await reader.cancel();
    try { await response.body?.cancel(); } catch { /* best effort */ }
  }
}

function openaiSSEError(error: any, requestId: string | null): Error {
  const code = String(error?.code || error?.type || 'unknown');
  const message = String(error?.message || '(no message)');
  const suffix = requestId ? ` (request id: ${requestId})` : '';
  const err: Error & Record<string, any> = new Error(`OpenAI SSE error: ${code} - ${message}${suffix}`);
  err.status = 200;
  err.error = error;
  if (requestId) err.requestId = requestId;
  return err;
}

function thoughtSignatureField(signature: string | undefined): Record<string, string> {
  return signature === undefined ? {} : { thought_signature: signature };
}

function httpError(status: number, statusText: string, body: string): Error & Record<string, any> {
  const err: Error & Record<string, any> = new Error(`OpenAI API error: ${status} ${statusText}: ${body}`);
  err.status = status;
  return err;
}

function createOpenAIRequestBody(target: any, params: any, stream: boolean) {
  const messages = target.convertMessages(params.system, params.messages);
  const tools = params.tools ? target.convertTools(params.tools) : undefined;
  const body: Record<string, any> = {
    model: params.model,
    [target.maxTokensField]: params.maxTokens,
    messages,
  };
  if (stream) body.stream = true;
  if (stream) body.stream_options = { include_usage: true };
  if (tools && tools.length > 0) body.tools = tools;
  applyOpenAIThinking(body, params.thinking);
  applyOpenAIReasoning(body, params.effort, params.thinking);
  return { messages, body };
}

async function fetchOpenAI(target: any, body: Record<string, any>, params: any): Promise<{ response: Response; imageFallback: boolean }> {
  const url = `${target.baseURL}/chat/completions`;
  const init = (messages: unknown): RequestInit => ({
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${target.apiKey}`,
    },
    body: JSON.stringify({ ...body, messages }),
    signal: params.signal,
  });
  let response = await scopedFetch(url, init(body.messages));
  let imageFallback = false;
  if (!response.ok) {
    const errBody = await response.text().catch(() => '');
    if (target.isImageNotSupportedError(response.status, errBody) && target.hasImageContent(body.messages)) {
      const strippedMessages = target.stripImageContent(body.messages);
      response = await scopedFetch(url, init(strippedMessages));
      if (!response.ok) {
        const retryErrBody = await response.text().catch(() => '');
        throw httpError(response.status, response.statusText, retryErrBody);
      }
      imageFallback = true;
    } else {
      throw httpError(response.status, response.statusText, errBody);
    }
  }
  return { response, imageFallback };
}

function createGuardedOpenAIMessage(this: any, params: any): Promise<any> {
  const target = this as any;
  return (async () => {
    const { body } = createOpenAIRequestBody(target, params, false);
    const { response, imageFallback } = await fetchOpenAI(target, body, params);
    const data = await response.json();
    const result = target.convertResponse(data);
    if (imageFallback) {
      result.warnings = ['Provider does not support image input; images were stripped from the request'];
    }
    return result;
  })();
}

async function* createGuardedOpenAIMessageStream(this: any, params: any): AsyncGenerator<any> {
  const target = this as any;
  const { body } = createOpenAIRequestBody(target, params, true);
  const { response, imageFallback } = await fetchOpenAI(target, body, params);
  let currentBlockIndex = -1;
  const toolCalls = new Map<number, { id: string; name: string; arguments: string; thoughtSignature?: string }>();
  const yieldedToolCallIndices = new Set<number>();
  const completedToolCallIndices = new Set<number>();
  const parseWarnings: string[] = imageFallback
    ? ['Provider does not support image input; images were stripped from the request']
    : [];
  const terminal = { sawDone: false };
  let sawFinishReason = false;
  const requestId = response.headers.get('x-request-id');
  try {
    for await (const chunk of parseSSEStream(response, params.signal, (raw) => {
      parseWarnings.push(`SSE parse error, dropped chunk: ${raw.slice(0, 100)}`);
    }, terminal)) {
      if (chunk.error) throw openaiSSEError(chunk.error, requestId);
      if (chunk.usage) {
        yield {
          type: 'usage',
          index: -1,
          warnings: parseWarnings.length > 0 ? [...parseWarnings] : undefined,
          usage: {
            input_tokens: chunk.usage.prompt_tokens || 0,
            output_tokens: chunk.usage.completion_tokens || 0,
            totalInputTokens: chunk.usage.prompt_tokens || 0,
            cache_read_input_tokens: chunk.usage?.prompt_tokens_details?.cached_tokens || undefined,
          },
          rawUsage: chunk.usage,
        };
        parseWarnings.length = 0;
      }
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) sawFinishReason = true;
      const delta = choice.delta;
      if (!delta) continue;
      const messageThoughtSignature = delta.extra_content?.google?.thought_signature;
      if (typeof messageThoughtSignature === 'string') {
        yield { type: 'message_signature', index: -1, message_thought_signature: messageThoughtSignature };
      }
      const reasoningContent = delta.reasoning_content || delta.reasoning;
      if (reasoningContent) yield { type: 'thinking', index: currentBlockIndex, delta: reasoningContent };
      if (delta.content) yield { type: 'text', index: currentBlockIndex, delta: delta.content };
      if (delta.tool_calls) {
        for (const tc of delta.tool_calls) {
          const index = tc.index || 0;
          currentBlockIndex = index;
          if (!toolCalls.has(index)) toolCalls.set(index, { id: tc.id || '', name: '', arguments: '' });
          const call = toolCalls.get(index)!;
          if (tc.id) call.id = tc.id;
          if (tc.function?.name) call.name += tc.function.name;
          if (tc.function?.arguments) call.arguments += tc.function.arguments;
          const thoughtSignature = tc.extra_content?.google?.thought_signature;
          const signatureArrived = typeof thoughtSignature === 'string';
          if (signatureArrived) call.thoughtSignature = thoughtSignature;
          if (!yieldedToolCallIndices.has(index) && call.name) {
            yield {
              type: 'tool_use', index, id: call.id, name: call.name, input: '',
              ...thoughtSignatureField(call.thoughtSignature),
            };
            yieldedToolCallIndices.add(index);
          } else if (signatureArrived && call.name) {
            yield { type: 'tool_use', index, id: call.id, name: call.name, ...thoughtSignatureField(thoughtSignature) };
          }
        }
      }
      if (choice.finish_reason) {
        for (const [index, call] of toolCalls) {
          if (call.name && !completedToolCallIndices.has(index)) {
            yield {
              type: 'tool_use', index, id: call.id, name: call.name, input: call.arguments,
              ...thoughtSignatureField(call.thoughtSignature),
            };
            completedToolCallIndices.add(index);
          }
        }
      }
    }
  } catch (streamErr) {
    for (const [index, call] of toolCalls) {
      if (call.name && !completedToolCallIndices.has(index)) {
        yield {
          type: 'tool_use', index, id: call.id, name: call.name, input: call.arguments,
          ...thoughtSignatureField(call.thoughtSignature),
        };
        completedToolCallIndices.add(index);
      }
    }
    throw streamErr;
  }
  for (const [index, call] of toolCalls) {
    if (call.name && !completedToolCallIndices.has(index)) {
      yield {
        type: 'tool_use', index, id: call.id, name: call.name, input: call.arguments,
        ...thoughtSignatureField(call.thoughtSignature),
      };
    }
  }
  if (!terminal.sawDone && !sawFinishReason && !params.signal?.aborted) {
    throw Object.assign(new Error('OpenAI stream ended without completion ([DONE]/finish_reason not received)'), { streamInterrupted: true });
  }
  yield { type: 'done', index: -1 };
}

const installedTargets = new WeakSet<object>();

/** Install per-instance transport guards once; global fetch is left untouched. */
export function installProviderTransportGuard(provider: any): boolean {
  if (!provider || typeof provider !== 'object') return false;
  if (installedTargets.has(provider)) return true;
  // AnthropicProvider wraps @anthropic-ai/sdk; its client.fetch instance field is
  // consulted by the Anthropic SDK for initial requests AND retry-after retries.
  const client = provider.client;
  if (client && typeof client === 'object' && typeof client.fetch === 'function') {
    const originalFetch = client.fetch as FetchFn;
    let fallbackGuard: OutboundGuard | undefined;
    const guardedClientFetch: FetchFn = async (input, init) => {
      const guard = scopeStorage.getStore() ?? fallbackGuard;
      if (guard) await guard();
      return originalFetch.call(client, input, init);
    };
    client.fetch = guardedClientFetch;
    // Also retain the active guard on the provider instance so timer-based SDK
    // retries never lose the AsyncLocalStorage scope across sleep boundaries.
    for (const method of ['createMessage', 'createMessageStream'] as const) {
      if (typeof provider[method] !== 'function') continue;
      const originalMethod = provider[method].bind(provider);
      provider[method] = (...args: unknown[]) => {
        fallbackGuard = scopeStorage.getStore() ?? fallbackGuard;
        return originalMethod(...args);
      };
    }
  }
  if (provider.apiType === 'openai-completions'
    && typeof provider.convertMessages === 'function'
    && typeof provider.convertResponse === 'function') {
    provider.createMessage = createGuardedOpenAIMessage;
    provider.createMessageStream = createGuardedOpenAIMessageStream;
  }
  installedTargets.add(provider);
  return true;
}

export function withGuardedOutboundFetch<T>(
  beforeFetch: OutboundGuard,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return scopeStorage.run(beforeFetch, work);
  } catch (error) {
    return Promise.reject(error);
  }
}

export async function* withGuardedOutboundFetchStream<T>(
  beforeFetch: OutboundGuard,
  work: () => AsyncGenerator<T>,
): AsyncGenerator<T> {
  let generator: AsyncGenerator<T> | undefined;
  try {
    generator = scopeStorage.run(beforeFetch, () => work());
    while (true) {
      const next = await scopeStorage.run(beforeFetch, () => generator!.next());
      if (next.done) return next.value;
      yield next.value;
    }
  } finally {
    try { await generator?.return?.(undefined as never); } catch { /* best effort */ }
  }
}
