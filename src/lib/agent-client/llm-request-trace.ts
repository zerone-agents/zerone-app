import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';

const STATE_KEY = '__zerone_llm_request_trace_state__';

interface TraceState {
  installed: boolean;
  sessionStorage: AsyncLocalStorage<string>;
}

type TraceGlobal = typeof globalThis & { [STATE_KEY]?: TraceState };

function getTraceState(): TraceState {
  const traceGlobal = globalThis as TraceGlobal;
  traceGlobal[STATE_KEY] ??= {
    installed: false,
    sessionStorage: new AsyncLocalStorage<string>(),
  };
  return traceGlobal[STATE_KEY];
}

function summarizeSchema(schema: unknown): { type?: unknown; properties: string[]; hash: string } {
  const value = schema && typeof schema === 'object'
    ? schema as { type?: unknown; properties?: unknown }
    : {};
  const properties = value.properties && typeof value.properties === 'object'
    ? Object.keys(value.properties as Record<string, unknown>).sort()
    : [];
  return {
    type: value.type,
    properties,
    hash: createHash('sha256').update(JSON.stringify(schema ?? null)).digest('hex').slice(0, 12),
  };
}

async function readRequestBody(input: string | URL | Request, init?: RequestInit): Promise<string | null> {
  if (typeof init?.body === 'string') return init.body;
  if (input instanceof Request) {
    try {
      return await input.clone().text();
    } catch {
      return null;
    }
  }
  return null;
}

export function installDevLlmRequestTrace(): void {
  if (process.env.NODE_ENV !== 'development') return;
  const state = getTraceState();
  if (state.installed) return;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    try {
      const body = await readRequestBody(input, init);
      if (body) {
        const parsed = JSON.parse(body) as { model?: unknown; tools?: unknown };
        if (Array.isArray(parsed.tools)) {
          const tools = parsed.tools.map((tool) => {
            const value = tool as { name?: unknown; input_schema?: unknown };
            return {
              name: value.name,
              schema: summarizeSchema(value.input_schema),
            };
          });
          console.log(`[llm-request-tools:${state.sessionStorage.getStore() ?? 'unknown'}] ${JSON.stringify({
            model: parsed.model,
            count: tools.length,
            tools,
          })}`);
        }
      }
    } catch {
      // Tracing must never alter request behavior.
    }
    return originalFetch(input, init);
  };
  state.installed = true;
}

export function traceLlmRequestSession<T>(sessionId: string, iterable: AsyncIterable<T>): AsyncIterable<T> {
  const sessionStorage = getTraceState().sessionStorage;
  const iterator = iterable[Symbol.asyncIterator]();
  return {
    [Symbol.asyncIterator]() {
      return {
        next: (value?: unknown) => sessionStorage.run(sessionId, () => iterator.next(value as never)),
        return: (value?: unknown) => iterator.return
          ? sessionStorage.run(sessionId, () => iterator.return!(value as never))
          : Promise.resolve({ done: true, value: value as T }),
        throw: (error?: unknown) => iterator.throw
          ? sessionStorage.run(sessionId, () => iterator.throw!(error))
          : Promise.reject(error),
      };
    },
  };
}
