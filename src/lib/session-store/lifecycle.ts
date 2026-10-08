type Closeable = { close(): Promise<void> };
interface Lifecycle {
  stopping: boolean;
  pending: Set<Promise<Closeable>>;
}

const key = '__zeroneSessionRuntimeLifecycle__';
function lifecycle(): Lifecycle {
  const shared = globalThis as Record<string, unknown>;
  return (shared[key] ??= { stopping: false, pending: new Set<Promise<Closeable>>() }) as Lifecycle;
}

/** Register before initialization can yield; shutdown cannot miss a new writer. */
export function trackRuntimeCreation<T extends Closeable>(create: () => Promise<T>): Promise<T> {
  const state = lifecycle();
  if (state.stopping) return Promise.reject(new Error('session runtimes shutting down'));
  const pending = Promise.resolve().then(create).then(runtime => {
    const close = runtime.close.bind(runtime);
    let closing: Promise<void> | undefined;
    runtime.close = () => {
      closing ??= Promise.resolve().then(close).then(() => { state.pending.delete(pending); });
      return closing;
    };
    return runtime;
  }, error => {
    state.pending.delete(pending);
    throw error;
  });
  state.pending.add(pending);
  return pending;
}

export async function closeSessionRuntimes(): Promise<void> {
  const state = lifecycle();
  state.stopping = true;
  const results = await Promise.allSettled([...state.pending].map(async pending => (await pending).close()));
  const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'runtime settlement failed');
}
