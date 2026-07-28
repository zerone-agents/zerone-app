import type { RuntimeStreamEvent, ServerStreamState, Subscriber } from './stream-registry/types';
import type { SSEEvent, SessionStreamSnapshot } from '@/types';
import { applySSEEvent } from './stream-registry/apply-event';
import { buildServerSnapshot } from './stream-registry/snapshot';
import { STREAM_IDLE_TIMEOUT_MS, GC_DELAY_MS, EVENT_LOG_LIMIT } from './stream-registry/types';
import { markBlocksComplete } from './stream-session-manager/stream-blocks';
import { assembleFinalContent } from './stream-session-manager/final-content';

const HEARTBEAT_INTERVAL_MS = 5_000;

const GLOBAL_KEY = '__streamRegistry__' as const;

/**
 * StreamRegistry owns agent streams on the server (main) side. It:
 *   - registers streams keyed by sessionId,
 *   - consumes the upstream and fans raw chunks out to all subscribers,
 *   - tracks idle time and aborts stale streams,
 *   - retains the final snapshot for a short GC window so late
 *     `subscribe()` calls (reconnection) can restore UI state.
 *
 * The registry is a process-wide singleton via `getStreamRegistry()`.
 */
export class StreamRegistry {
  private states = new Map<string, ServerStreamState>();
  private pendingInterruptions = new Map<string, unknown>();
  private pendingSteers = new Map<string, number>();
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private gcTimers = new Set<ReturnType<typeof setTimeout>>();

  static getInstance(): StreamRegistry {
    const g = globalThis as Record<string, unknown>;
    if (!g[GLOBAL_KEY]) g[GLOBAL_KEY] = new StreamRegistry();
    return g[GLOBAL_KEY] as StreamRegistry;
  }

  /**
   * Register a new stream for a session. If an active stream already exists
   * for this sessionId, it is interrupted first.
   *
   * `createStream` receives the AbortController the registry created, so the
   * registry retains full lifecycle control regardless of renderer state.
   *
   * The upstream agent stream is tee'd: one branch is consumed by the registry
   * (for fan-out to subscribers), the other is returned as `collectorStream`
   * so the caller can persist the stream to the DB independently. The
   * collector branch keeps flowing even if all subscribers disconnect.
   *
   * Returns `{ collectorStream }` — a live `ReadableStream<string>` the caller
   * must consume (e.g. via `collectStreamResponse`).
   */
  register(
    sessionId: string,
    createStream: (abortController: AbortController) => ReadableStream<string>,
    opts: { sdkSessionId: string },
  ): { collectorStream: ReadableStream<string> } {
    if (this.states.get(sessionId)?.snapshot.phase === 'active') {
      this.interrupt(sessionId);
    }

    const abortController = new AbortController();
    const interruptBeforeStart = this.pendingInterruptions.has(sessionId);
    const pendingInterruptReason = this.pendingInterruptions.get(sessionId);
    this.pendingInterruptions.delete(sessionId);
    const state: ServerStreamState = {
      sessionId,
      sdkSessionId: opts.sdkSessionId,
      snapshot: this.freshSnapshot(sessionId),
      subscribers: new Map(),
      abortController,
      lastEventTime: Date.now(),
      startedAt: Date.now(),
      accumulatedText: '',
      accumulatedReasoning: '',
      streamingBlocksArray: [],
      toolUsesArray: [],
      toolResultsArray: [],
      toolOutputAccumulated: '',
      toolTimeoutInfo: null,
      isIdleTimeout: false,
      sequence: 0,
      eventLog: [],
      runtimeListeners: new Set(),
    };
    this.states.set(sessionId, state);
    this.startIdleCheck();

    // Tee the agent stream: registry consumes one branch for fan-out, the
    // other branch is handed back to the caller for DB persistence. Both
    // branches receive every chunk independently — a subscriber (renderer)
    // disconnecting only drops a subscriber, not the collector.
    let sourceStream: ReadableStream<string>;
    if (interruptBeforeStart) {
      // A headless caller can be cancelled while /api/chat is still doing its
      // asynchronous pre-registration work. Consume that cancellation as part
      // of registration and do not invoke the agent factory at all.
      abortController.abort(pendingInterruptReason);
      sourceStream = new ReadableStream<string>({
        start(controller) {
          controller.close();
        },
      });
    } else {
      sourceStream = createStream(abortController);
    }
    const [forRegistry, forCollector] = sourceStream.tee();

    this.consumeStream(sessionId, forRegistry).catch((err) => {
      console.error(`[StreamRegistry] consume error for ${sessionId}:`, err);
    });

    return { collectorStream: forCollector };
  }

  private recordEvent(state: ServerStreamState, event: SSEEvent): void {
    state.sequence += 1;
    const runtimeEvent = { seq: state.sequence, startedAt: state.startedAt, event };
    state.eventLog.push(runtimeEvent);
    if (state.eventLog.length > EVENT_LOG_LIMIT) state.eventLog.shift();
    for (const listener of state.runtimeListeners) listener(runtimeEvent);
  }

  private freshSnapshot(sessionId: string): SessionStreamSnapshot {
    return {
      sessionId,
      phase: 'active',
      streamingContent: '',
      streamingReasoning: '',
      streamingBlocks: [],
      toolUses: [],
      toolResults: [],
      streamingToolOutput: '',
      statusText: undefined,
      pendingPermission: null,
      permissionResolved: null,
      startedAt: Date.now(),
      completedAt: null,
      error: null,
      errorCode: null,
      errorParams: null,
      finalMessageContent: null,
      pendingQuestions: [],
      lastUsage: null,
    };
  }

  /**
   * Consume the upstream stream. Each chunk is forwarded verbatim (as bytes)
   * to every live subscriber. On normal completion or error, the snapshot
   * phase transitions and the session is scheduled for GC.
   */
  private async consumeStream(
  sessionId: string,
  stream: ReadableStream<string>,
): Promise<void> {
  const state = this.states.get(sessionId);
  if (!state) return;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  // SSE events can span multiple chunks; buffer carries the trailing
  // partial line across reads.
  let buffer = '';
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  const heartbeatPayload = new TextEncoder().encode(':heartbeat\n\n');

  try {
    // Send periodic SSE comment lines to keep the subscriber connection alive
    // through proxies and the Next.js dev server, which may idle-timeout long
    // requests even when data is flowing.
    heartbeatTimer = setInterval(() => {
      for (const [subId, sub] of state.subscribers) {
        try {
          sub.controller.enqueue(heartbeatPayload);
        } catch {
          state.subscribers.delete(subId);
        }
      }
    }, HEARTBEAT_INTERVAL_MS);

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      state.lastEventTime = Date.now();
      // Upstream is typed as string, but SSE transports carry bytes.
      const raw = value as unknown;
      const chunk =
        raw instanceof Uint8Array
          ? raw
          : new TextEncoder().encode(String(value));
      // Parse SSE events from this chunk and update the snapshot.
      // The chunk may complete one or more `data: ...\n` lines or leave a
      // trailing partial line — the buffer handles the latter.
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const payload = line.slice(6);
        // Skip the subscriber-facing snapshot events we emit ourselves —
        // they're not agent SSE events.
        // Parse and apply; malformed payloads are silently ignored.
        try {
          const event = JSON.parse(payload) as { type?: string };
          // Only apply agent-originated events. Skip our own `snapshot`
          // fan-out events (which would otherwise be interpreted as
          // agent data and cause recursive snapshot updates).
          if (event.type === 'snapshot') continue;
          const typedEvent = event as SSEEvent;
          applySSEEvent(state, typedEvent);
          this.recordEvent(state, typedEvent);
        } catch {
          // not JSON or parse error — skip
        }
      }

      // Legacy internal subscribers receive the raw chunk only after the
      // authoritative runtime state and sequence have advanced.
      for (const [subId, sub] of state.subscribers) {
        try {
          sub.controller.enqueue(chunk);
        } catch {
          state.subscribers.delete(subId);
        }
      }
    }
    // Flush any trailing buffered line (defensive: well-formed SSE always
    // ends with \n, but real-world streams occasionally omit it).
    if (buffer.startsWith('data: ')) {
      try {
        const event = JSON.parse(buffer.slice(6)) as { type?: string };
        if (event.type !== 'snapshot') {
          const typedEvent = event as SSEEvent;
          applySSEEvent(state, typedEvent);
          this.recordEvent(state, typedEvent);
        }
      } catch {
        // trailing partial — ignore
      }
      buffer = '';
    }
    this.complete(state, {
      phase: state.abortController.signal.aborted
        ? 'stopped'
        : state.snapshot.errorCode
          ? 'error'
          : 'completed',
    });
  } catch (err) {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (state.abortController.signal.aborted) {
      this.complete(state, { phase: 'stopped' });
    } else {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      this.complete(state, {
        phase: 'error',
        error: msg,
        errorCode: 'streamError.general',
      });
    }
  } finally {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }
}

  /** Apply a terminal phase to the state's snapshot and notify subscribers. */
  private complete(
    state: ServerStreamState,
    overrides: Partial<Pick<SessionStreamSnapshot, 'phase' | 'error' | 'errorCode'>> & {
      phase: SessionStreamSnapshot['phase'];
    },
  ): void {
    if (overrides.phase === 'error') {
      state.streamingBlocksArray = state.streamingBlocksArray.filter(
        (block) => block.id !== `retry-${state.sessionId}`,
      );
    }
    markBlocksComplete(state);
    const finalMessageContent = assembleFinalContent(state, state.accumulatedText) || null;
    state.snapshot = {
      ...buildServerSnapshot(state),
      ...overrides,
      completedAt: Date.now(),
      finalMessageContent,
      isUserStopped: overrides.phase === 'stopped',
      isSteered: state.snapshot.isSteered,
    };
    this.recordEvent(state, {
      type: overrides.phase === 'stopped' ? 'stopped' : overrides.phase === 'error' ? 'error' : 'done',
      data: overrides.error ?? '',
    });
    this.notifySubscribersSnapshot(state);
    // Terminal snapshot delivered: close the live SSE channel so the renderer
    // observes completion immediately instead of waiting for the GC timer.
    for (const sub of state.subscribers.values()) {
      try {
        sub.controller.close();
      } catch {
        // already closed; ignore
      }
    }
    this.scheduleGC(state);
  }

  /**
   * Subscribe to a session's stream. Returns a `ReadableStream<Uint8Array>`
   * (SSE-formatted) or `null` if the session is unknown.
   *
   * The first emitted event is always a full `snapshot` so a reconnecting UI
   * can restore its state before receiving live chunks.
   *
   * `onCancel` is invoked when this subscriber disconnects (e.g. renderer closes
   * the SSE connection). This is more reliable than `request.signal` for
   * detecting renderer drops behind proxies or during dev-server restarts.
   */
  subscribe(
    sessionId: string,
    opts?: { onCancel?: () => void },
  ): ReadableStream<Uint8Array> | null {
    const state = this.states.get(sessionId);
    if (!state) return null;
    const snapshot = buildServerSnapshot(state);
    const subId = `sub-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const subscribers = state.subscribers;
    return new ReadableStream<Uint8Array>({
      start(controller) {
        const sub: Subscriber = { id: subId, controller };
        subscribers.set(subId, sub);
        const snapEvent = `data: ${JSON.stringify({ type: 'snapshot', snapshot })}\n\n`;
        controller.enqueue(new TextEncoder().encode(snapEvent));
      },
      cancel() {
        subscribers.delete(subId);
        opts?.onCancel?.();
      },
    });
  }

  /** Abort the agent stream for a session. Safe to call on unknown sessions. */
  interrupt(sessionId: string): void {
    const state = this.states.get(sessionId);
    if (!state || state.snapshot.phase !== 'active') return;
    state.abortController.abort();
  }

  /**
   * Interrupt an active runtime, or remember the request until its imminent
   * registration. This hand-off is used by headless HTTP callers because
   * their request can be aborted while the route is still awaiting setup.
   */
  interruptOrLatch(sessionId: string, reason?: unknown): void {
    const state = this.states.get(sessionId);
    if (state?.snapshot.phase === 'active') {
      state.abortController.abort(reason);
      return;
    }
    this.pendingInterruptions.set(sessionId, reason);
  }

  /** Request interruption at the next SDK-safe output boundary. */
  requestSteer(sessionId: string): boolean {
    const state = this.states.get(sessionId);
    if (!state || state.snapshot.phase !== 'active') return false;
    this.pendingSteers.set(sessionId, (this.pendingSteers.get(sessionId) ?? 0) + 1);
    return true;
  }

  /** Cancel one not-yet-consumed steering request (for a removed queue item). */
  cancelSteer(sessionId: string): void {
    const pending = this.pendingSteers.get(sessionId) ?? 0;
    if (pending <= 1) this.pendingSteers.delete(sessionId);
    else this.pendingSteers.set(sessionId, pending - 1);
  }

  /**
   * Called directly by the Agent stream while its async generator is paused.
   * Aborting here prevents the SDK from beginning the following LLM turn.
   */
  interruptAtSteerBoundary(sessionId: string): boolean {
    const state = this.states.get(sessionId);
    const pending = this.pendingSteers.get(sessionId) ?? 0;
    if (!state || state.snapshot.phase !== 'active' || pending === 0) return false;
    this.cancelSteer(sessionId);
    state.snapshot = { ...state.snapshot, isSteered: true };
    state.abortController.abort(new Error('Steered by queued user message'));
    return true;
  }

  /**
   * Evict a retained terminal session snapshot and close any late subscribers.
   * Active sessions are intentionally left alone so a purge cannot interrupt a
   * generation that belongs to another lifecycle operation.
   */
  remove(sessionId: string): void {
    const state = this.states.get(sessionId);
    if (!state || state.snapshot.phase === 'active') return;

    for (const sub of state.subscribers.values()) {
      try {
        sub.controller.close();
      } catch {
        // The subscriber was already closed.
      }
    }
    state.subscribers.clear();
    state.runtimeListeners.clear();
    this.states.delete(sessionId);
  }

  /**
   * Stop the idle-check timer and clear all tracked sessions. Intended for
   * test teardown; production code uses the singleton for the process lifetime.
   */
  dispose(): void {
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    for (const handle of this.gcTimers) clearTimeout(handle);
    this.gcTimers.clear();
    this.pendingInterruptions.clear();
    this.pendingSteers.clear();
    for (const state of this.states.values()) {
      try {
        state.abortController.abort();
      } catch {
        // ignore
      }
      for (const sub of state.subscribers.values()) {
        try {
          sub.controller.close();
        } catch {
          // ignore
        }
      }
    }
    this.states.clear();
  }

  /** Check whether a session has an active (running) stream. */
  getStatus(sessionId: string): {
    active: boolean;
    phase?: string;
    startedAt?: number;
  } {
    const state = this.states.get(sessionId);
    if (!state) return { active: false };
    return {
      active: state.snapshot.phase === 'active',
      phase: state.snapshot.phase,
      startedAt: state.startedAt,
    };
  }

  /** Return active session ids so application shutdown can interrupt them as a group. */
  getActiveSessionIds(): string[] {
    return [...this.states.values()]
      .filter((state) => state.snapshot.phase === 'active')
      .map((state) => state.sessionId);
  }

  /** Get the current snapshot for a session (or null if unknown). */
  getSnapshot(sessionId: string): SessionStreamSnapshot | null {
    const state = this.states.get(sessionId);
    return state ? buildServerSnapshot(state) : null;
  }

  getSequence(sessionId: string): number {
    return this.states.get(sessionId)?.sequence ?? 0;
  }

  getEventsSince(sessionId: string, sinceSeq: number): RuntimeStreamEvent[] {
    return this.states.get(sessionId)?.eventLog.filter((item) => item.seq > sinceSeq) ?? [];
  }

  subscribeRuntime(
    sessionId: string,
    listener: (event: RuntimeStreamEvent) => void,
  ): (() => void) | null {
    const state = this.states.get(sessionId);
    if (!state) return null;
    state.runtimeListeners.add(listener);
    return () => state.runtimeListeners.delete(listener);
  }

  /**
   * Wait for a session's authoritative runtime snapshot to become terminal.
   * Completion is event-driven so callers observe the exact generation
   * lifecycle rather than inferring it from an HTTP response or polling.
   * Returns `null` when no runtime is registered for the session.
   */
  async waitForCompletion(
    sessionId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<SessionStreamSnapshot | null> {
    const getTerminalSnapshot = (): SessionStreamSnapshot | null | undefined => {
      const current = this.states.get(sessionId);
      if (!current) return null;
      return current.snapshot.phase === 'active'
        ? undefined
        : buildServerSnapshot(current);
    };

    const initial = getTerminalSnapshot();
    if (initial !== undefined) return initial;

    return new Promise<SessionStreamSnapshot | null>((resolve, reject) => {
      const state = this.states.get(sessionId);
      if (!state) {
        resolve(null);
        return;
      }

      let settled = false;
      const cleanup = () => {
        state.runtimeListeners.delete(onRuntimeEvent);
        options.signal?.removeEventListener('abort', onAbort);
      };
      const settle = (
        callback: (value: SessionStreamSnapshot | null) => void,
        value: SessionStreamSnapshot | null,
      ) => {
        if (settled) return;
        settled = true;
        cleanup();
        callback(value);
      };
      const onRuntimeEvent = () => {
        const terminal = getTerminalSnapshot();
        if (terminal !== undefined) settle(resolve, terminal);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(options.signal?.reason ?? new DOMException('The operation was aborted', 'AbortError'));
      };

      state.runtimeListeners.add(onRuntimeEvent);
      if (options.signal?.aborted) {
        onAbort();
        return;
      }
      options.signal?.addEventListener('abort', onAbort, { once: true });

      // Recheck after subscribing so a synchronous terminal transition cannot
      // be missed between the initial state read and listener registration.
      onRuntimeEvent();
    });
  }

  /** Push a snapshot event to all live subscribers. */
  private notifySubscribersSnapshot(state: ServerStreamState): void {
    const snap = buildServerSnapshot(state);
    const event = `data: ${JSON.stringify({ type: 'snapshot', snapshot: snap })}\n\n`;
    const encoded = new TextEncoder().encode(event);
    for (const [subId, sub] of state.subscribers) {
      try {
        sub.controller.enqueue(encoded);
      } catch {
        state.subscribers.delete(subId);
      }
    }
  }

  /** Start the idle-check interval if not already running. */
  private startIdleCheck(): void {
    if (this.idleTimer) return;
    this.idleTimer = setInterval(() => {
      for (const [sid, state] of this.states) {
        if (state.snapshot.phase !== 'active') continue;
        if (Date.now() - state.lastEventTime > STREAM_IDLE_TIMEOUT_MS) {
          state.isIdleTimeout = true;
          this.interrupt(sid);
        }
      }
    }, 5_000);
    // Don't keep the process alive solely for idle checking.
    this.idleTimer.unref?.();
  }

  /** Close all subscribers and remove the session after the GC delay. */
  private scheduleGC(completedState: ServerStreamState): void {
    const handle = setTimeout(
      () => {
        this.gcTimers.delete(handle);
        const currentState = this.states.get(completedState.sessionId);
        if (currentState !== completedState) return;
        for (const sub of completedState.subscribers.values()) {
          try {
            sub.controller.close();
          } catch {
            // already closed; ignore
          }
        }
        this.states.delete(completedState.sessionId);
      },
      GC_DELAY_MS,
    );
    this.gcTimers.add(handle);
    // Don't keep the process alive solely for GC.
    handle.unref?.();
  }
}

/** Access the process-wide StreamRegistry singleton. */
export function getStreamRegistry(): StreamRegistry {
  return StreamRegistry.getInstance();
}
