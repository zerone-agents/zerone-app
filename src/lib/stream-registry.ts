import type { ServerStreamState, Subscriber } from './stream-registry/types';
import type { SessionStreamSnapshot } from '@/types';
import { applySSEEvent } from './stream-registry/apply-event';
import { buildServerSnapshot } from './stream-registry/snapshot';
import { STREAM_IDLE_TIMEOUT_MS, GC_DELAY_MS } from './stream-registry/types';

const HEARTBEAT_INTERVAL_MS = 30_000;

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
    if (this.states.has(sessionId)) this.interrupt(sessionId);

    const abortController = new AbortController();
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
    };
    this.states.set(sessionId, state);
    this.startIdleCheck();

    // Tee the agent stream: registry consumes one branch for fan-out, the
    // other branch is handed back to the caller for DB persistence. Both
    // branches receive every chunk independently — a subscriber (renderer)
    // disconnecting only drops a subscriber, not the collector.
    const [forRegistry, forCollector] = createStream(abortController).tee();

    this.consumeStream(sessionId, forRegistry).catch((err) => {
      console.error(`[StreamRegistry] consume error for ${sessionId}:`, err);
    });

    return { collectorStream: forCollector };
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
      const now = Date.now();
      const subscribersCount = state.subscribers.size;
      const secondsSinceLastEvent = Math.round((now - state.lastEventTime) / 1000);
      console.log(
        `[StreamRegistry] heartbeat sessionId=${sessionId} subscribers=${subscribersCount} lastEvent=${secondsSinceLastEvent}s ago phase=${state.snapshot.phase}`,
      );
      for (const sub of state.subscribers.values()) {
        try {
          sub.controller.enqueue(heartbeatPayload);
        } catch {
          // subscriber disconnected; ignore
        }
      }
    }, HEARTBEAT_INTERVAL_MS);

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      state.lastEventTime = Date.now();
      // Upstream is typed as string, but SSE transports carry bytes; forward
      // whichever we received as a binary chunk to subscribers.
      const raw = value as unknown;
      const chunk =
        raw instanceof Uint8Array
          ? raw
          : new TextEncoder().encode(String(value));
      for (const sub of state.subscribers.values()) {
        try {
          sub.controller.enqueue(chunk);
        } catch {
          // subscriber disconnected; ignore
        }
      }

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
          console.log(`[StreamRegistry] upstream event sessionId=${sessionId} type=${event.type}`);
          applySSEEvent(state, event as Parameters<typeof applySSEEvent>[1]);
        } catch {
          // not JSON or parse error — skip
        }
      }
    }
    // Flush any trailing buffered line (defensive: well-formed SSE always
    // ends with \n, but real-world streams occasionally omit it).
    if (buffer.startsWith('data: ')) {
      try {
        const event = JSON.parse(buffer.slice(6)) as { type?: string };
        if (event.type !== 'snapshot') {
          applySSEEvent(state, event as Parameters<typeof applySSEEvent>[1]);
        }
      } catch {
        // trailing partial — ignore
      }
      buffer = '';
    }
    this.complete(state, { phase: 'completed' });
    console.log(`[StreamRegistry] consumeStream completed sessionId=${sessionId}`);
  } catch (err) {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (state.abortController.signal.aborted) {
      console.log(`[StreamRegistry] consumeStream aborted/stopped sessionId=${sessionId}`);
      this.complete(state, { phase: 'stopped' });
    } else {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      console.log(`[StreamRegistry] consumeStream error sessionId=${sessionId} error=${msg}`);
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
    state.snapshot = {
      ...buildServerSnapshot(state),
      ...overrides,
      completedAt: Date.now(),
    };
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
    this.scheduleGC(state.sessionId);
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
    console.log('[StreamRegistry] subscribe sessionId:', sessionId, 'phase:', snapshot.phase, 'existingSubscribers:', subscribers.size);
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
    if (!state) return;
    state.abortController.abort();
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

  /** Get the current snapshot for a session (or null if unknown). */
  getSnapshot(sessionId: string): SessionStreamSnapshot | null {
    const state = this.states.get(sessionId);
    return state ? buildServerSnapshot(state) : null;
  }

  /**
   * Wait for a session's stream to finish (phase !== 'active'). Resolves
   * immediately if the session is unknown or already terminal.
   */
  async waitForCompletion(sessionId: string): Promise<void> {
    const state = this.states.get(sessionId);
    if (!state || state.snapshot.phase !== 'active') return;
    return new Promise<void>((resolve) => {
      const check = () => {
        const s = this.states.get(sessionId);
        if (!s || s.snapshot.phase !== 'active') {
          resolve();
          return;
        }
        const handle = setTimeout(check, 500);
        handle.unref?.();
      };
      check();
    });
  }

  /** Push a snapshot event to all live subscribers. */
  private notifySubscribersSnapshot(state: ServerStreamState): void {
    const snap = buildServerSnapshot(state);
    const event = `data: ${JSON.stringify({ type: 'snapshot', snapshot: snap })}\n\n`;
    const encoded = new TextEncoder().encode(event);
    for (const sub of state.subscribers.values()) {
      try {
        sub.controller.enqueue(encoded);
      } catch {
        // subscriber disconnected; ignore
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
  private scheduleGC(sessionId: string): void {
    const handle = setTimeout(
      () => {
        this.gcTimers.delete(handle);
        const state = this.states.get(sessionId);
        if (!state) return;
        for (const sub of state.subscribers.values()) {
          try {
            sub.controller.close();
          } catch {
            // already closed; ignore
          }
        }
        this.states.delete(sessionId);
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
