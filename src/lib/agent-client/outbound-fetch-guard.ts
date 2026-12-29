import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * SDK 4.3.0's OpenAI provider performs its own image->text fallback by calling
 * the ambient `fetch` a second time inside one `createMessageStream`/`createMessage`
 * invocation. A provider-method wrapper only sees the first call, so the guard
 * must also run at the actual outbound HTTP boundary.
 *
 * The SDK does not expose a per-provider fetch option for OpenAI. We therefore
 * install a short-lived, AsyncLocalStorage-scoped delegate around the ambient
 * fetch for the duration of one guarded provider call, preserve the exact
 * fetch that was present when the call started, and restore it when the
 * provider call/generator finishes. Concurrent calls keep independent guard
 * contexts and the baseline fetch is untouched outside active calls.
 */
const scopeStorage = new AsyncLocalStorage<() => void>();

type FetchFn = typeof fetch;

const globalState = globalThis as typeof globalThis & {
  __zeroneOutboundFetchGuardV1?: {
    depth: number;
    baseline: FetchFn | null;
    dispatcher: FetchFn | null;
  };
};

function state() {
  return globalState.__zeroneOutboundFetchGuardV1 ??= {
    depth: 0,
    baseline: null,
    dispatcher: null,
  };
}

function installScope(): void {
  const current = state();
  if (current.depth++ > 0) return;
  const baseline = globalThis.fetch;
  const dispatcher: FetchFn = async (input, init) => {
    const beforeFetch = scopeStorage.getStore();
    // Synchronous persisted-state check before every actual HTTP request,
    // including SDK-internal fallback/retry requests.
    beforeFetch?.();
    return baseline(input, init);
  };
  current.baseline = baseline;
  current.dispatcher = dispatcher;
  globalThis.fetch = dispatcher;
}

function releaseScope(): void {
  const current = state();
  if (current.depth <= 0) return;
  if (--current.depth > 0) return;
  const dispatcher = current.dispatcher;
  const baseline = current.baseline;
  current.dispatcher = null;
  current.baseline = null;
  if (dispatcher && globalThis.fetch === dispatcher && baseline) {
    globalThis.fetch = baseline;
  }
}

export function withGuardedOutboundFetch<T>(
  beforeFetch: () => void,
  work: () => Promise<T>,
): Promise<T> {
  installScope();
  try {
    return scopeStorage.run(beforeFetch, work).finally(releaseScope);
  } catch (error) {
    releaseScope();
    throw error;
  }
}

export async function* withGuardedOutboundFetchStream<T>(
  beforeFetch: () => void,
  work: () => AsyncGenerator<T>,
): AsyncGenerator<T> {
  installScope();
  let generator: AsyncGenerator<T> | undefined;
  try {
    generator = work();
    while (true) {
      const next = await scopeStorage.run(beforeFetch, () => generator!.next());
      if (next.done) return next.value;
      yield next.value;
    }
  } finally {
    try { await generator?.return?.(undefined as never); } catch { /* best effort */ }
    releaseScope();
  }
}
