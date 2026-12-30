import type { CanonicalRuntimeEvent, RuntimeStreamEvent, ServerStreamState } from './stream-registry/types';
import type { AgentRuntimeEvent, SessionStreamSnapshot } from '@/types';
import { applyIncrementalRuntimeEvent } from './live-stream/incremental-state';
import { buildServerSnapshot } from './stream-registry/snapshot';
import { STREAM_IDLE_TIMEOUT_MS, GC_DELAY_MS } from './stream-registry/types';
import { StreamReplayLog, type ReplaySlice } from './stream-registry/replay-log';
import { markBlocksComplete } from './stream-session-manager/stream-blocks';
import { assembleFinalContent } from './stream-session-manager/final-content';
import type { StreamGenerationStore, ChatInput } from './db/stream-generations';
import { RegistrySignals } from './live-stream/registry-signals';
import type { StreamGenerationInventory, StreamSignal, StreamSummarySnapshot } from './live-stream/protocol';
import { encodeRuntimeEvent } from './live-stream/event-codec';

const GLOBAL_KEY = '__streamRegistry__' as const;

export interface StreamGenerationHandle {
  generationId: string;
  terminalObserved: Promise<number>;
}

interface RegisteredStreamState extends ServerStreamState {
  signals: RegistrySignals;
  replayLog: StreamReplayLog;
  generationId: string;
  resolveTerminal: (sequence: number) => void;
  rejectTerminal: (error: unknown) => void;
  lifecycle?: StreamGenerationStore;
  stopRetention?: () => void;
  sawSuccessfulResult?: boolean;
  lastRoundAssistantComplete?: boolean;
}

/**
 * StreamRegistry owns agent streams on the server (main) side. It:
 *   - registers streams keyed by sessionId,
 *   - consumes the upstream and fans raw chunks out to all subscribers,
 *   - tracks idle time and aborts stale streams,
   *   - retains durable generations until database-confirmed reconciliation,
   *     so reconnects never lose their only unpersisted content.
 *
 * The registry is a process-wide singleton via `getStreamRegistry()`.
 */
export class StreamRegistry {
  private signalListeners = new Map<string, Set<(signal: StreamSignal) => void>>();
  private globalSignalListeners = new Set<(signal: StreamSignal) => void>();
  // The session index selects the active/latest generation; retained generations have independent ownership.
  private states = new Map<string, RegisteredStreamState>();
  private generations = new Map<string, Map<string, RegisteredStreamState>>();
  private pendingInterruptions = new Map<string, unknown>();
  private pendingSteers = new Map<string, Map<string, number>>();
  private legacySteerSeq = 0;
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
   * Returns `{ collectorStream }` — a live typed runtime event stream the caller
   * must consume (e.g. via `collectStreamResponse`).
   */
  register(
    sessionId: string,
    createStream: (abortController: AbortController, generationId: string) => ReadableStream<AgentRuntimeEvent>,
    opts: {
      sdkSessionId: string;
      lifecycle?: StreamGenerationStore;
      input?: ChatInput;
      /** Preallocated continuation generation support. */
      generationId?: string;
      startedAt?: number;
      originKind?: import('./db/stream-generations').GenerationOriginKind;
      chainId?: string;
      boundProviderId?: string | null;
      boundModel?: string | null;
      boundModelSelectionId?: string | null;
      boundCwd?: string | null;
      boundAgentId?: string | null;
      boundProviderDigest?: string | null;
      boundAgentDigest?: string | null;
      boundSkillDigest?: string | null;
      preparationId?: string;
      cronExecution?: { executionId: string; claimEpoch: number };
      queueItemId?: string;
      sessionUpdates?: {
        model?: string;
        providerName?: string;
        providerId?: string;
        title?: string;
      };
      /** False when claim registration already persisted the generation row atomically. */
      registerGeneration?: boolean;
    },
  ): { collectorStream: ReadableStream<AgentRuntimeEvent>; generation: StreamGenerationHandle } {
    if (this.states.get(sessionId)?.snapshot.phase === 'active') {
      this.interrupt(sessionId);
    }

    const abortController = new AbortController();
    const interruptBeforeStart = this.pendingInterruptions.has(sessionId);
    const pendingInterruptReason = this.pendingInterruptions.get(sessionId);
    this.pendingInterruptions.delete(sessionId);
    const generationId = opts.generationId ?? crypto.randomUUID();
    const startedAt = opts.startedAt ?? Date.now();
    let resolveTerminal!: (sequence: number) => void;
    let rejectTerminal!: (error: unknown) => void;
    const terminalObserved = new Promise<number>((resolve, reject) => { resolveTerminal = resolve; rejectTerminal = reject; });
    // Registration callers may attach their collector after synchronous lifecycle failure.
    void terminalObserved.catch(() => {});
    const state: RegisteredStreamState = {
      signals: new RegistrySignals(),
      replayLog: new StreamReplayLog(generationId),
      generationId,
      resolveTerminal,
      rejectTerminal,
      lifecycle: opts.lifecycle,
      sessionId,
      sdkSessionId: opts.sdkSessionId,
      snapshot: this.freshSnapshot(sessionId),
      abortController,
      lastEventTime: Date.now(),
      startedAt,
      accumulatedText: '',
      accumulatedReasoning: '',
      streamingBlocksArray: [],
      toolUsesArray: [],
      toolResultsArray: [],
      pendingToolUseCounts: new Map(),
      pendingToolUsePreviews: new Set(),
      toolOutputAccumulated: '',
      toolTimeoutInfo: null,
      isIdleTimeout: false,
      sequence: 0,
      eventLog: [],
      runtimeListeners: new Set(),
      sawSuccessfulResult: false,
      lastRoundAssistantComplete: false,
    };
    if (opts.registerGeneration !== false) {
      opts.lifecycle?.registerStreamGeneration(sessionId, generationId, state.startedAt, opts.input, {
        originKind: opts.originKind,
        chainId: opts.chainId,
        boundProviderId: opts.boundProviderId,
        boundModel: opts.boundModel,
        boundModelSelectionId: opts.boundModelSelectionId,
        boundCwd: opts.boundCwd,
        boundAgentId: opts.boundAgentId,
        boundProviderDigest: opts.boundProviderDigest,
        boundAgentDigest: opts.boundAgentDigest,
        boundSkillDigest: opts.boundSkillDigest,
        preparationId: opts.preparationId,
        ...(opts.cronExecution ? { cronExecution: opts.cronExecution } : {}),
        queueItemId: opts.queueItemId,
        sessionUpdates: opts.sessionUpdates,
      });
    }
    this.states.set(sessionId, state);
    let generations = this.generations.get(sessionId);
    if (!generations) this.generations.set(sessionId, generations = new Map());
    generations.set(generationId, state);
    this.startIdleCheck();

    // Tee the agent stream: registry consumes one branch for fan-out, the
    // other branch is handed back to the caller for DB persistence. Both
    // branches receive every chunk independently — a subscriber (renderer)
    // disconnecting only drops a subscriber, not the collector.
    let sourceStream: ReadableStream<AgentRuntimeEvent>;
    if (interruptBeforeStart) {
      // A headless caller can be cancelled while /api/chat is still doing its
      // asynchronous pre-registration work. Consume that cancellation as part
      // of registration and do not invoke the agent factory at all.
      abortController.abort(pendingInterruptReason);
      sourceStream = new ReadableStream<AgentRuntimeEvent>({
        start(controller) {
          controller.close();
        },
      });
    } else {
      try {
        sourceStream = createStream(abortController, generationId);
      } catch (error) {
        if (opts.input) opts.lifecycle?.discardRejectedInput(sessionId, generationId);
        this.complete(state, { phase: 'error', error: error instanceof Error ? error.message : String(error), errorCode: 'streamError.general' });
        throw error;
      }
    }
    const [forRegistry, forCollector] = sourceStream.tee();

    this.consumeStream(state, forRegistry).catch((err) => {
      console.error(`[StreamRegistry] consume error for ${sessionId}:`, err);
    });

    return { collectorStream: forCollector, generation: { generationId, terminalObserved } };
  }

  private recordEvent(state: RegisteredStreamState, event: CanonicalRuntimeEvent, terminal = false): void {
    const events = encodeRuntimeEvent(event, state.generationId, state.startedAt, state.sequence + 1);
    // Publish only after the whole original event is in canonical state: snapshots cannot
    // contain its final value labelled with an intermediate fragment sequence.
    for (const item of events) { state.sequence = item.seq; state.replayLog.append(item); }
    const runtimeEvent = { ...events[events.length - 1], event };
    const signal = state.signals.observe(state.sessionId, runtimeEvent, state.snapshot, terminal);
    if (signal) {
      for (const listener of this.signalListeners.get(state.sessionId) ?? []) {
        try { listener(structuredClone(signal)); } catch { /* Transport failure must not stop collection. */ }
      }
      for (const listener of this.globalSignalListeners) {
        try { listener(structuredClone(signal)); } catch { /* Transport failure must not stop collection. */ }
      }
    }
    for (const item of events) for (const listener of state.runtimeListeners) listener(item);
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

  /** Track last-round completion semantics; a tool-round assistant_complete is not final. */
  private trackCompletionEvidence(state: RegisteredStreamState, event: AgentRuntimeEvent): void {
    if (event.type === 'tool_use' || event.type === 'tool_result') {
      state.lastRoundAssistantComplete = false;
      return;
    }
    if (event.type === 'text') {
      if (state.lastRoundAssistantComplete) state.lastRoundAssistantComplete = false;
      return;
    }
    if (event.type === 'status') {
      try {
        const statusData = JSON.parse(event.data) as { _internal?: boolean; type?: string };
        if (statusData._internal && statusData.type === 'assistant_complete') {
          state.lastRoundAssistantComplete = true;
        }
      } catch { /* malformed status has no completion proof */ }
      return;
    }
    if (event.type === 'result') {
      try {
        const resultData = JSON.parse(event.data) as { subtype?: string; is_error?: boolean; error?: unknown };
        state.sawSuccessfulResult = resultData.subtype === 'success' && !resultData.is_error && !resultData.error;
      } catch { state.sawSuccessfulResult = false; }
      return;
    }
    if (event.type === 'error') state.sawSuccessfulResult = false;
  }

  private async consumeStream(
    state: RegisteredStreamState,
    stream: ReadableStream<AgentRuntimeEvent>,
  ): Promise<void> {
    const reader = stream.getReader();
    let sourceStopped = false;

    try {
      while (true) {
        const { done, value: event } = await reader.read();
        if (done) break;
        state.lastEventTime = Date.now();
        if (event.type === 'stopped') sourceStopped = true;
        this.trackCompletionEvidence(state, event);
        const canonical = { ...event, projectionClock: { id: `${state.generationId}:${state.sequence + 1}`, time: Date.now() } };
        applyIncrementalRuntimeEvent(state, canonical);
        this.recordEvent(state, canonical);
      }
      this.complete(state, {
        phase: state.abortController.signal.aborted || sourceStopped
          ? 'stopped'
          : state.snapshot.errorCode || state.snapshot.error
            ? 'error'
            : 'completed',
      });
    } catch (err) {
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
      reader.releaseLock();
    }
  }

  /** Apply a terminal phase to the authoritative snapshot. */
  private complete(
    state: RegisteredStreamState,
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
      type: 'stream_terminal',
      data: JSON.stringify({ phase: state.snapshot.phase, completedAt: state.snapshot.completedAt,
        error: state.snapshot.error, errorCode: state.snapshot.errorCode, errorParams: state.snapshot.errorParams,
        isUserStopped: state.snapshot.isUserStopped, isSteered: state.snapshot.isSteered }),
    }, true);
    try {
      // Evidence must commit before the terminal transition so restart or a
      // rejected terminal write can never infer completion from last text.
      const evidence: 'completed' | 'failed' | 'interrupted' = overrides.phase === 'error'
        ? 'failed'
        : overrides.phase === 'stopped'
          ? (state.sawSuccessfulResult && state.lastRoundAssistantComplete ? 'completed' : 'interrupted')
          : 'completed';
      state.lifecycle?.recordStreamEndEvidence(state.sessionId, state.generationId, evidence);
      state.lifecycle?.markGenerationTerminal(state.sessionId, state.generationId, state.sequence);
      state.resolveTerminal(state.sequence);
    } catch (error) {
      state.rejectTerminal(error);
    }
    this.scheduleGC(state);
  }

  /** Abort the agent stream for a session. Safe to call on unknown sessions. */
  interrupt(sessionId: string): void {
    const state = this.states.get(sessionId);
    if (!state || state.snapshot.phase !== 'active') return;
    state.abortController.abort();
  }

  /** Abort only the exact `(sessionId, generationId)` active stream. */
  interruptGeneration(sessionId: string, generationId: string): boolean {
    const state = this.findState(sessionId, generationId);
    if (!state || state.snapshot.phase !== 'active') return false;
    state.abortController.abort();
    return true;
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

  /**
   * True when the runtime is waiting for a model response — either before the
   * first token or after all tool calls have completed — with no active
   * streaming block, pending tool call, or interactive prompt blocking it.
   */
  private canSteerImmediately(state: RegisteredStreamState): boolean {
    if (state.accumulatedText.length > 0 || state.accumulatedReasoning.length > 0) {
      return false;
    }
    if (state.streamingBlocksArray.some((block) => block.isStreaming || block.isPending)) {
      return false;
    }
    if (state.pendingToolUsePreviews && state.pendingToolUsePreviews.size > 0) {
      return false;
    }
    if (state.pendingToolUseCounts && state.pendingToolUseCounts.size > 0) {
      return false;
    }
    if (state.toolUsesArray.some((tool) => !state.toolResultsArray.some((result) => result.tool_use_id === tool.id))) {
      return false;
    }
    if (state.snapshot.pendingPermission || state.snapshot.pendingQuestions.length > 0) {
      return false;
    }
    return true;
  }

  /** Request interruption immediately when waiting for a model response, or at the next SDK-safe boundary. */
  requestSteer(sessionId: string, itemId?: string): boolean {
    const state = this.states.get(sessionId);
    if (!state || state.snapshot.phase !== 'active') return false;

    if (this.canSteerImmediately(state)) {
      state.snapshot = { ...state.snapshot, isSteered: true };
      state.abortController.abort(new Error('Steered by queued user message'));
      return true;
    }

    let pending = this.pendingSteers.get(sessionId);
    if (!pending) this.pendingSteers.set(sessionId, pending = new Map());
    const key = itemId ?? `__legacy:${++this.legacySteerSeq}`;
    pending.set(key, 1);
    return true;
  }

  /** Cancel one not-yet-consumed steering request (by stable item id when provided). */
  cancelSteer(sessionId: string, itemId?: string): void {
    const pending = this.pendingSteers.get(sessionId);
    if (!pending || pending.size === 0) return;
    if (itemId) {
      pending.delete(itemId);
    } else {
      const last = [...pending.keys()].pop();
      if (last) pending.delete(last);
    }
    if (pending.size === 0) this.pendingSteers.delete(sessionId);
  }

  /**
   * Called directly by the Agent stream while its async generator is paused.
   * Aborting here prevents the SDK from beginning the following LLM turn.
   */
  interruptAtSteerBoundary(sessionId: string): boolean {
    const state = this.states.get(sessionId);
    const pending = this.pendingSteers.get(sessionId);
    if (!state || state.snapshot.phase !== 'active' || !pending || pending.size === 0) return false;
    const first = pending.keys().next().value;
    if (first) pending.delete(first);
    if (pending.size === 0) this.pendingSteers.delete(sessionId);
    state.snapshot = { ...state.snapshot, isSteered: true };
    state.abortController.abort(new Error('Steered by queued user message'));
    return true;
  }

  /** Evict a retained terminal snapshot without interrupting active work. */
  remove(sessionId: string, generationId?: string): void {
    // Explicit session deletion must release all completed generations, not only the latest.
    if (generationId === undefined) {
      for (const id of [...(this.generations.get(sessionId)?.keys() ?? [])]) this.remove(sessionId, id);
      return;
    }
    const state = this.findState(sessionId, generationId);
    if (!state || state.snapshot.phase === 'active') return;

    state.stopRetention?.();
    state.stopRetention = undefined;
    state.runtimeListeners.clear();
    this.generations.get(sessionId)?.delete(state.generationId);
    if (this.generations.get(sessionId)?.size === 0) this.generations.delete(sessionId);
    if (this.states.get(sessionId) === state) this.states.delete(sessionId);
  }

  /**
   * Stop the idle-check timer and clear all tracked sessions. Intended for
   * test teardown; production code uses the singleton for the process lifetime.
   */
  dispose(): void {
    this.signalListeners.clear();
    this.globalSignalListeners.clear();
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    for (const handle of this.gcTimers) clearTimeout(handle);
    this.gcTimers.clear();
    this.pendingInterruptions.clear();
    this.pendingSteers.clear();
    for (const state of [...this.generations.values()].flatMap(generations => [...generations.values()])) {
      state.stopRetention?.();
      state.stopRetention = undefined;
      try {
        state.abortController.abort();
      } catch {
        // ignore
      }
    }
    this.states.clear();
    this.generations.clear();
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

  /** Return the generation id of the currently active local stream, if any. */
  getActiveGenerationId(sessionId: string): string | undefined {
    const state = this.states.get(sessionId);
    return state?.snapshot.phase === 'active' ? state.generationId : undefined;
  }

  /** Return active session ids so application shutdown can interrupt them as a group. */
  getActiveSessionIds(): string[] {
    return [...this.states.values()]
      .filter((state) => state.snapshot.phase === 'active')
      .map((state) => state.sessionId);
  }

  /** Return exact active `(sessionId, generationId)` snapshots across all active streams. */
  getActiveGenerationSnapshots(): Array<{ sessionId: string; generationId: string }> {
    const result: Array<{ sessionId: string; generationId: string }> = [];
    for (const generations of this.generations.values()) {
      for (const state of generations.values()) {
        if (state.snapshot.phase === 'active') {
          result.push({ sessionId: state.sessionId, generationId: state.generationId });
        }
      }
    }
    return result;
  }

  /** Get the current snapshot for a session (or null if unknown). */
  private findState(sessionId: string, generationId?: string): RegisteredStreamState | undefined {
    return generationId === undefined ? this.states.get(sessionId) : this.generations.get(sessionId)?.get(generationId);
  }

  getSnapshot(sessionId: string, generationId?: string): SessionStreamSnapshot | null {
    const state = this.findState(sessionId, generationId);
    return state ? buildServerSnapshot(state) : null;
  }

  getSequence(sessionId: string, generationId?: string): number {
    return this.findState(sessionId, generationId)?.sequence ?? 0;
  }

  getEventsSince(sessionId: string, sinceSeq: number, generationId?: string): RuntimeStreamEvent[] {
    return this.findState(sessionId, generationId)?.replayLog.replay(sinceSeq)?.events ?? [];
  }

  getReplay(sessionId: string, generationId: string, sinceSeq: number): ReplaySlice | null {
    return this.findState(sessionId, generationId)?.replayLog.replay(sinceSeq) ?? null;
  }

  subscribeRuntime(
    sessionId: string,
    listener: (event: RuntimeStreamEvent) => void,
    generationId?: string,
  ): (() => void) | null {
    const state = this.findState(sessionId, generationId);
    if (!state) return null;
    state.runtimeListeners.add(listener);
    return () => state.runtimeListeners.delete(listener);
  }

  subscribeSignals(sessionId: string, listener: (signal: StreamSignal) => void): () => void {
    let listeners = this.signalListeners.get(sessionId);
    if (!listeners) this.signalListeners.set(sessionId, listeners = new Set());
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.signalListeners.delete(sessionId);
    };
  }

  subscribeAllSignals(listener: (signal: StreamSignal) => void): () => void {
    this.globalSignalListeners.add(listener);
    return () => { this.globalSignalListeners.delete(listener); };
  }

  getAllSummarySnapshots(): StreamSummarySnapshot[] {
    const result: StreamSummarySnapshot[] = [];
    for (const state of this.states.values()) {
      const phase = state.snapshot.phase === 'reconnecting' ? 'active' : state.snapshot.phase;
      result.push({
        type: 'stream.summary-snapshot',
        sessionId: state.sessionId,
        generationId: state.generationId,
        summary: {
          phase,
          pendingPermission: phase === 'active' && !!state.snapshot.pendingPermission && !state.snapshot.permissionResolved,
          pendingQuestions: phase === 'active' ? state.snapshot.pendingQuestions.length : 0,
        },
      });
    }
    return result;
  }

  getSignals(sessionId: string, generationId: string): StreamSignal[] {
    const state = this.findState(sessionId, generationId);
    return state?.signals.current(state.snapshot) ?? [];
  }

  /**
   * Wait for a session's authoritative runtime snapshot to become terminal.
   * Completion is event-driven so callers observe the exact generation
   * lifecycle rather than inferring it from an HTTP response or polling.
   * Returns `null` when no runtime is registered for the session.
   */
  async waitForCompletion(
    sessionId: string,
    options: { signal?: AbortSignal; generationId?: string } = {},
  ): Promise<SessionStreamSnapshot | null> {
    const state = options.generationId !== undefined
      ? this.findState(sessionId, options.generationId)
      : this.states.get(sessionId);
    const getTerminalSnapshot = (): SessionStreamSnapshot | null | undefined => {
      const current = state;
      if (!current) return null;
      return current.snapshot.phase === 'active'
        ? undefined
        : buildServerSnapshot(current);
    };

    const initial = getTerminalSnapshot();
    if (initial !== undefined) return initial;

    return new Promise<SessionStreamSnapshot | null>((resolve, reject) => {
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

  /** Durable generations have a reconciliation barrier, never a wall-clock eviction deadline. */
  private scheduleGC(completedState: RegisteredStreamState): void {
    if (this.findState(completedState.sessionId, completedState.generationId) !== completedState) return;
    if (completedState.lifecycle) {
      const lifecycle = completedState.lifecycle;
      const releaseReconciled = (inventory?: StreamGenerationInventory) => {
        // The client loads the local recovery from history, never via replay or ACK.
        if (inventory && [inventory.activeGeneration, ...inventory.unreconciledGenerations]
          .some(item => item?.generationId === completedState.generationId && item.recoveredInputId)) {
          this.remove(completedState.sessionId, completedState.generationId);
          return;
        }
        const persisted = lifecycle.readPersistedGeneration(completedState.sessionId, completedState.generationId);
        if (persisted?.reconciledAt != null) this.remove(completedState.sessionId, completedState.generationId);
      };
      completedState.stopRetention = lifecycle.subscribeInventory(completedState.sessionId, releaseReconciled);
      releaseReconciled();
      return;
    }
    const handle = setTimeout(
      () => {
        this.gcTimers.delete(handle);
        const currentState = this.findState(completedState.sessionId, completedState.generationId);
        if (currentState !== completedState) return;
        this.remove(completedState.sessionId, completedState.generationId);
      },
      GC_DELAY_MS,
    );
    this.gcTimers.add(handle);
    completedState.stopRetention = () => { clearTimeout(handle); this.gcTimers.delete(handle); };
    // Don't keep the process alive solely for GC.
    handle.unref?.();
  }
}

/** Access the process-wide StreamRegistry singleton. */
export function getStreamRegistry(): StreamRegistry {
  return StreamRegistry.getInstance();
}
