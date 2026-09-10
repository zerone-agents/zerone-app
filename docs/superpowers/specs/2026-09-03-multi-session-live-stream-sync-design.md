# Multi-session live stream synchronization design

## Summary

Zerone currently sends a complete, cumulatively growing stream snapshot for every subscribed running session at most once every 100 ms. A renderer keeps subscriptions for all running sessions, including sessions that are not displayed. With several concurrent sessions, the server repeatedly serializes full text, reasoning, blocks, tool calls, results, and tool output; the renderer repeatedly parses and stores those snapshots. This makes transport and parsing work grow with both the number of sessions and the accumulated output size.

Replace that path with a versioned, generation-scoped live synchronization protocol carried over independent data and control WebSocket connections. Ordinary content is sent as verifiable ordered delta batches: every 50-100 ms for the foreground session and at most one second apart for background sessions. Lifecycle signals use the control connection so data backpressure cannot cause head-of-line blocking. The renderer maintains lightweight checkpoints for running sessions but publishes content changes to React only for the foreground session. Switching sessions paints the cached checkpoint immediately and catches up from its last applied sequence within 100-300 ms. Complete snapshots become a recovery mechanism rather than the normal transport, and live state remains owned until the corresponding generation is durably persisted and reconciled.

This design does not change the App Nap product setting. `app_activity_keepalive` continues to determine whether background Agent work may keep the application active. Live synchronization remains correct regardless of that setting.

## Goals

- Keep permission requests, AskUserQuestion events, failures, and completions immediately visible in the sidebar and notification system for every running session.
- Show a cached view immediately when switching sessions. The first frame may be at most one second stale.
- Catch the selected session up to the server's current state within 100-300 ms under normal local conditions.
- Make ordinary transport and parsing cost proportional to newly produced output, rather than accumulated output.
- Prevent background sessions from causing ChatView or Markdown rendering work.
- Bound WebSocket queues and recover deterministically from slow clients, reconnects, delayed messages from an earlier run of the same session, duplicate messages, and sequence gaps.
- Preserve complete active-session content; do not silently truncate output to meet a memory target.
- Leave a clean future integration seam for the SDK's proposed pluggable `SessionStorage` capability.

## Non-goals

- Changing Agent execution concurrency or provider behavior.
- Removing or changing the semantics of the App Nap/keepalive setting.
- Making the SDK transcript and UI rendering blocks share the same representation.
- Waiting for `zerone-agents/agent-sdk#4` before improving live synchronization.
- Replacing the application-wide session message cache beyond the changes needed to consume live stream state.

## Current behavior and failure mode

`StreamRegistry` already assigns a monotonically increasing sequence to runtime events and retains a bounded event log. `ws-server.ts` subscribes to registry events, but its normal content transport calls `getSnapshot()` and sends a complete `SessionStreamSnapshot` up to ten times per second. `stream-session-manager.ts` keeps a WebSocket subscription for every running stream until that stream finishes, not merely for the displayed session.

A complete snapshot repeats cumulative fields:

- streaming text and reasoning;
- streaming block arrays;
- tool-use and tool-result arrays;
- accumulated tool output;
- permission, question, usage, and terminal state.

For `k` concurrent sessions, a steady event rate `r`, and accumulated state size `n`, the repeated serialization, transfer, and parsing cost is approximately proportional to `k * r * n`. As `n` grows during a response, total work over the response can approach quadratic growth. Only one ChatView is mounted, but all running sessions still consume renderer main-thread time through WebSocket parsing and state replacement.

## Architecture

Introduce a deep `LiveStreamSync` module. Its interface hides transport modes, sequence validation, replay, batching, fallback snapshots, and reconnect ordering from UI callers.

```ts
interface LiveStreamSync {
  track(sessionId: string): void;
  setForeground(sessionId: string | null): void;
  getActiveCheckpoint(sessionId: string): SessionStreamCheckpoint | null;
  getCheckpoint(sessionId: string, generationId: string): SessionStreamCheckpoint | null;
  subscribeSummaries(listener: () => void): () => void;
  subscribeForeground(listener: (state: SessionStreamView) => void): () => void;
}
```

The implementation spans three modules:

1. `StreamRegistry` remains the server-side authority for live runtime state and ordered runtime events.
2. `StreamSyncServer` adapts registry events to two versioned WebSocket channels. It classifies events, batches content on the data channel, sends lifecycle state on the control channel, applies independent backpressure policies, replays retained events, and emits recovery snapshots.
3. Renderer `LiveStreamSync` owns generation-keyed stream documents, active-generation selection per session, sequence cursors, subscriptions, reconnect recovery, foreground selection, summary publication, and view materialization.

Two states must remain distinct:

- **Foreground session:** the session currently displayed by ChatView. It controls content delivery latency and React publication.
- **Window visibility:** whether the Electron window is visible, minimized, hidden, or occluded. It controls non-critical painting and timer frequency, not protocol correctness.

When the window is hidden, ordinary content batches may use the background interval even for the selected session. Critical signals retain their bounded control-channel delivery path. The App Nap setting independently controls whether Agent execution may keep the app active.

## Protocol

### Version negotiation

The runtime WebSocket handshake advertises `protocolVersion: 2` and a channel role of `data` or `control`. The renderer opens one shared connection of each role. Both sides must agree on version 2 before stream subscriptions begin. A packaged app ships its server and renderer together, so a mismatch indicates a stale development renderer, partial update, or corrupt runtime. On mismatch, stop stream synchronization and request a page reload rather than silently running both legacy snapshots and v2 deltas.

Each invocation registered for a session receives a new opaque `generationId`. Sequence numbers are monotonic only inside `(sessionId, generationId)` and start again for a new generation. The registry stores active and retained terminal entries by the composite key, so registering a replacement generation cannot overwrite the old generation while it is awaiting persistence or reconciliation. The registry state, replay entries, snapshots, persisted commit metadata, renderer documents, checkpoints, and every generation-specific protocol message carry the generation; the control inventory request is the deliberate discovery exception. A renderer must never apply or acknowledge a message whose generation differs from the document it targets.

### Client messages

```ts
type StreamControlSubscribe = {
  type: 'stream.control-subscribe';
  protocolVersion: 2;
  sessionIds: string[];
};

type StreamDataSubscribe = {
  type: 'stream.data-subscribe';
  protocolVersion: 2;
  sessionId: string;
  generationId: string;
  subscriptionEpoch: string;
  mode: 'foreground' | 'background';
  sinceSeq: number;
};

type StreamSetMode = {
  type: 'stream.set-mode';
  sessionId: string;
  generationId: string;
  subscriptionEpoch: string;
  mode: 'foreground' | 'background';
  sinceSeq: number;
};

type StreamCatchup = {
  type: 'stream.catchup';
  sessionId: string;
  generationId: string;
  replacesSubscriptionEpoch: string;
  subscriptionEpoch: string;
  sinceSeq: number;
};

type StreamSignalAck = {
  type: 'stream.signal-ack';
  sessionId: string;
  generationId: string;
  eventId: string;
};

type StreamReconciled = {
  type: 'stream.reconciled';
  sessionId: string;
  generationId: string;
  commitToken: string;
};
```

The renderer begins with `stream.control-subscribe`; it does not need an in-memory generation checkpoint to discover work. After receiving the generation inventory described below, it opens data subscriptions only for generations that still require live content. Each data subscription has an opaque, client-generated `subscriptionEpoch`, unique for that session on the current connection. `sinceSeq` is the greatest contiguous sequence applied for that exact generation and epoch. Receiving a control signal does not advance it.

### Server messages

```ts
type DeltaOperation = {
  fromSeq: number;
  throughSeq: number;
  kind: DeltaOperationKind;
  payload: DeltaOperationPayload;
};

type StreamDeltaBatch = {
  type: 'stream.delta-batch';
  sessionId: string;
  generationId: string;
  subscriptionEpoch: string;
  fromSeq: number;
  throughSeq: number;
  operations: DeltaOperation[];
};

type GenerationDescriptor = {
  generationId: string;
  state: 'running' | 'terminal-awaiting-persist' | 'persisted-awaiting-reconciliation' | 'interrupted';
  headSeq: number | null;
  startedAt: number;
  interruptedAt?: number; // Present only for durable, uncommitted process-restart interruption.
  persistedProof: null | {
    committedThroughSeq: number;
    commitToken: string;
  };
};

type StreamGenerationInventory = {
  type: 'stream.generation-inventory';
  sessionId: string;
  inventoryRevision: number;
  activeGeneration: GenerationDescriptor | null;
  unreconciledGenerations: GenerationDescriptor[];
};

type StreamSignal = {
  type: 'stream.signal';
  sessionId: string;
  generationId: string;
  eventId: string;
  eventSeq: number;
  kind: 'permission' | 'question' | 'failed' | 'completed';
  action: 'requested' | 'resolved' | 'terminal';
  emittedAt: number;
  deliveryDeadlineAt: number;
  summary: SessionStreamSummary;
  preview?: string; // Notification-only text, bounded to 512 UTF-16 code units; never full tool input/output.
};

type StreamSnapshotChunk = {
  type: 'stream.snapshot-chunk';
  sessionId: string;
  generationId: string;
  subscriptionEpoch: string;
  snapshotId: string;
  partIndex: number;
  partCount: number;
  throughSeq: number;
  reason: 'sequence-gap' | 'retention-expired' | 'invalid-checkpoint';
  encodedChunk: string;
};

type StreamResyncRequired = {
  type: 'stream.resync-required';
  sessionId: string;
  generationId: string;
  subscriptionEpoch: string;
  reason: 'backpressure' | 'server-reset';
};

type StreamPersisted = {
  type: 'stream.persisted';
  sessionId: string;
  generationId: string;
  committedThroughSeq: number;
  commitToken: string;
};

type StreamPersistFailed = {
  type: 'stream.persist-failed';
  sessionId: string;
  generationId: string;
  retryable: boolean;
};

type StreamReconciledAck = {
  type: 'stream.reconciled-ack';
  sessionId: string;
  generationId: string;
  commitToken: string;
  reconciledAt: number;
};
```

`stream.delta-batch`, `stream.snapshot-chunk`, and `stream.resync-required` travel only on the data connection and echo the current `subscriptionEpoch`. `stream.generation-inventory`, `stream.signal`, `stream.persisted`, `stream.persist-failed`, and `stream.reconciled-ack` travel only on the control connection. `stream.data-subscribe`, `stream.set-mode`, and `stream.catchup` target the data connection; `stream.control-subscribe`, `stream.signal-ack`, and `stream.reconciled` target the control connection.

For every requested session, the control response contains the current active generation plus every distinct generation whose durable reconciliation state is incomplete. The list is assembled from live registry entries and database proof rows with `reconciledAt IS NULL`; it therefore survives renderer and server restarts. The active generation is not duplicated in `unreconciledGenerations`. The renderer recreates generation-keyed reconciliation records for the entire inventory before activating data delivery.

`inventoryRevision` is a durable, monotonically increasing integer per session. Generation registration allocates a new revision in the same database transaction that creates its lifecycle row. Terminal observation, the atomic messages-and-proof commit, and the reconciliation update each allocate the next revision in their respective state transaction. After each commit, the server pushes a complete `stream.generation-inventory` update to every control subscriber tracking that session; in-memory registry transitions publish only after their corresponding durable revision exists. Reconnect and explicit state queries return the latest committed revision.

A registration inventory is enqueued before any data subscription for or signal from the new generation is accepted. Because that already makes the generation known, a terminal signal may take the immediate control path while the durable terminal inventory transition commits; the revised inventory is pushed immediately after that commit. For persistence and reconciliation, the committed inventory update is enqueued before the corresponding `stream.persisted` or `stream.reconciled-ack`. These rules preserve the critical-signal deadline while making every dependent durable state discoverable; revision rejection supplies correctness if updates are duplicated or delayed across reconnects.

The renderer stores `lastInventoryRevision` per session. It accepts a greater revision as a complete replacement, treats an equal and byte-equivalent inventory as an idempotent duplicate, treats equal-but-different content as a protocol error, and ignores a lower revision. Because every update is a complete inventory, a revision jump does not require applying missing intermediate revisions. Thus a delayed update naming generation A cannot move `activeGenerationBySession` back from the later generation B.

The control connection establishes the authoritative inventory before any data subscription is activated. A data message received before that declaration is buffered only within a small fixed handshake bound; if the declaration does not arrive, only the data connection is restarted. This prevents cross-connection scheduling from making the first data batch look authoritative on its own.

### Ordered events and immediate signals

Registry finalization emits one canonical `stream_terminal` operation with validated phase, completion timestamp, error metadata and stop flags. It is separate from SDK `done`/`error` events: a renderer must apply final state without appending the original error text again. SDK terminal notifications can still be immediate; only this registry operation establishes the canonical terminal sequence used by persistence proofs.

Oversized original runtime events are JSON-encoded into consecutive `runtime_fragment` canonical events before sequence assignment. Each fragment has a `fragmentId`, `partIndex`, and `partCount`, and occupies a singleton operation span. The renderer checkpoints an unfinished fragment assembly with its applied sequence, then validates and applies the original event exactly once after assembly. This preserves tool-output newline/progress semantics and also bounds structural events with large tool inputs/results. Snapshot capture observes the complete original event and its final fragment sequence atomically. Fragment operations are never coalesced.

`StreamSignal.action` separates newly requested work from resolution-only summary updates, including when other questions remain pending. Only `requested` and `terminal` actions generate user notifications; `resolved` updates the sidebar without generating another request notification. A source terminal event and the registry's final terminal event share one stable generation-scoped notification ID, so immediate notice does not wait for stream closure or cause a duplicate notification during finalization.

`StreamDeltaBatch` is the canonical ordered input to the renderer reducer. Before mutating the document, the renderer validates all of the following:

```text
batch.generationId == document.generationId
batch.subscriptionEpoch == subscription.currentEpoch
batch.fromSeq == document.appliedSeq + 1
operations[0].fromSeq == batch.fromSeq
operations[i].fromSeq == operations[i - 1].throughSeq + 1
operations[last].throughSeq == batch.throughSeq
```

Every operation must also have `fromSeq <= throughSeq` and a payload valid for its kind. It applies the entire batch atomically only after that validation, then advances `appliedSeq` to `throughSeq`. Duplicate batches for the current generation and epoch whose `throughSeq` is no greater than `appliedSeq` are ignored. Partially overlapping or gapped batches trigger catch-up and are not partially applied. Messages from an older generation, unknown generation, or replaced subscription epoch are dropped without affecting the current document.

An accepted batch must contain at least one operation. Empty progress is never represented by advancing `throughSeq`; heartbeats and summary-only changes belong to the control protocol.

`StreamSignal` is a control-channel notification. It exists so a delayed or backpressured data batch cannot delay a permission request, question, failure, or completion. The renderer immediately applies its summary to the sidebar and notification subsystem and deduplicates notifications by `(sessionId, generationId, eventId)`. It acknowledges the signal but does not advance `appliedSeq`. The corresponding canonical runtime event remains in the later ordered batch so state eventually converges through one reducer path.

Signal state must be reconstructable from authoritative sources: live lifecycle state from the registry and committed persistence/reconciliation state from database proof rows. Unacknowledged actionable signals are retained until acknowledged or resolved. A reconnect first receives `stream.generation-inventory`, then the current outstanding permission/question and terminal/persistence state for every returned generation. This makes acknowledgements and in-memory publication optimizations, not the sole source of correctness.

## Event batching

Each client/session subscription owns server-side delivery state:

```ts
interface SubscriptionState {
  generationId: string;
  subscriptionEpoch: string;
  mode: 'foreground' | 'background';
  deliveryPhase: 'live' | 'replaying';
  sentThroughSeq: number;
  pendingOperations: DeltaOperation[];
  replayReason: 'foreground-promotion' | 'explicit-catchup' | 'reconnect' | null;
  replayStartSeq: number | null;
  replayHeadSeq: number | null;
  postReplayEvents: SequencedRuntimeEvent[];
  flushTimer: NodeJS.Timeout | null;
}
```

Every timer, queued flush, replay continuation, and WebSocket send callback captures the epoch that created it and rechecks it against `SubscriptionState.subscriptionEpoch` before sending or mutating delivery state. Replacing an epoch therefore cancels logical work even when the underlying callback cannot be physically removed.

The normal maximum batching delay is:

- foreground session: 50-100 ms;
- background session: 1,000 ms;
- hidden application window: 1,000 ms for all ordinary content;
- critical lifecycle signal: sent immediately on the independent control connection, subject to the delivery deadline below.

Changing a subscription from background to foreground cancels its background timer and enters the replay procedure below. It must not directly flush an ordinary pending batch across that boundary. A terminal event on a subscription already in `live` phase flushes its canonical ordered batch immediately or directly after its signal; in `replaying` phase it joins `postReplayEvents` and cannot interleave with replay chunks.

The registry replay log always retains the original sequenced events. Coalescing occurs only at the transport encoding edge. A content operation may span several raw sequence items only when they are consecutive, have the same coalescible kind, and target the same logical block or tool output; its payload is the exact ordered concatenation and its `fromSeq/throughSeq` declare the consumed span. Structural operations such as tool use, tool result, compact, permission, question, retry, and terminal transitions always have `fromSeq == throughSeq`. No operation may span across one. The batch-level continuity validation therefore proves that every raw sequence position is represented even when payloads are coalesced.

## Session switching

When the user selects session B:

1. `LiveStreamSync.setForeground(B)` synchronously selects B's current active generation and its locally held checkpoint.
2. React renders that checkpoint on the first frame, with no loading state and no network dependency.
3. The renderer sends `stream.set-mode` with `mode: foreground`, B's `generationId`, and B's `appliedSeq`.
4. Under the subscription lock, the server changes B to `replaying` with reason `foreground-promotion`. On this healthy, same-connection optimization path, WebSocket ordering guarantees that batches whose send callbacks already succeeded will arrive before the new replay batches, so it may record `replayStartSeq = max(rendererAppliedSeq, sentThroughSeq)`. It then captures `headSeq`, records it as `replayHeadSeq`, and discards encoded `pendingOperations` through that head; their canonical events remain in the registry replay log.
5. While `replaying`, registry events greater than `headSeq` are appended to `postReplayEvents`; the ordinary live flush path is disabled for this subscription.
6. The server reads the complete retained interval `(replayStartSeq, headSeq]` from the canonical registry log and sends its batches serially. It does not begin the next replay send until the previous WebSocket send callback succeeds.
7. After the last replay batch succeeds, the server drains `postReplayEvents` in contiguous sequence order, including events that arrive while draining. Only when the queue is empty does it atomically change the subscription back to `live` and restore foreground batching.
8. The renderer applies replay and post-replay batches atomically and publishes at most one foreground revision per batch.
9. The previous foreground session changes to background mode but remains tracked while any generation is running or awaiting reconciliation.

This `replaying` phase is also used for explicit catch-up and reconnect replay, but its start rule differs. A `stream.catchup` request means the renderer rejected or did not apply data after its declared `appliedSeq`; therefore `sentThroughSeq` is not evidence of acceptance and must not advance the replay cursor. The renderer first allocates a new `subscriptionEpoch` for only the affected `(sessionId, generationId)` and sends it with the epoch being replaced. Under that subscription's lock, the server atomically invalidates the old epoch, clears its timers and encoded queues, sets `replayReason = 'explicit-catchup'` and `replayStartSeq = rendererAppliedSeq`, and fully replays from that cursor. Already-buffered messages tagged with the old epoch may still arrive on the shared connection, but the renderer drops them. Other session subscriptions continue normally. Reconnect uses the same client-authoritative start rule with fresh epochs. Only a routine foreground promotion within an unchanged healthy epoch may use the `sentThroughSeq` ordering optimization.

A generation replacement, missing retained event, malformed batch, sequence gap, or subscription-local replay backpressure replaces only that subscription's epoch and resumes from the renderer's last atomically applied contiguous sequence. A transport-level WebSocket failure still reconnects the shared data connection and recreates all subscriptions with fresh epochs. Live batches from a replaced epoch are never accepted after its recovery begins.

Epoch replacement has a per-subscription retry budget and bounded exponential backoff. Repeated failure falls back to one generation-scoped snapshot and then pauses only that subscription until an event, timer, or foreground selection retries it. It must not close the shared socket, consume an unbounded retry loop, or delay sends for healthy subscriptions.

The cached first frame may be no more than one second stale during a healthy connection. Under normal local load, the catch-up must complete within 100-300 ms.

If the server cannot replay a contiguous interval, it captures one recovery snapshot at `throughSeq` and encodes it as bounded `stream.snapshot-chunk` frames. The renderer validates a common generation, epoch, snapshot ID, sequence, part count, and contiguous part indexes, then replaces the document only after the complete bounded assembly is decoded. Events greater than `throughSeq` remain behind the subscription replay barrier until snapshot assembly completes, avoiding an intermediate partially merged state.

## Renderer stream documents

Canonical runtime events carry a registry-assigned `projectionClock` (`id = generationId:firstSeq`, `time = ingestion time`). The metadata is attached only to the registry branch; the collector receives the unchanged SDK event. Both server and renderer derive display block identifiers and elapsed times from this clock, never from the replaying machine's wall clock. JSON fragmentation preserves the clock with the original event. A recovery snapshot followed by deltas must retain the same block identities. Block-local text/reasoning buffers contain only their own segment; aggregate transcript buffers must not be copied into every subsequent block.

The renderer stores normalized incremental documents instead of repeated complete snapshots. Documents are keyed by `(sessionId, generationId)`, while a separate `activeGenerationBySession` index identifies which generation navigation and foreground rendering should select:

```ts
interface StreamDocument {
  sessionId: string;
  generationId: string;
  appliedSeq: number;
  revision: number;
  phase: StreamPhase;
  textChunks: string[];
  reasoningChunks: string[];
  blockOrder: string[];
  blocksById: Map<string, StreamingBlock>;
  toolUsesById: Map<string, ToolUseInfo>;
  toolResultsById: Map<string, ToolResultInfo>;
  pendingPermission: PermissionRequest | null;
  pendingQuestions: PendingQuestion[];
  usage: TokenUsage | null;
  updatedAt: number;
}
```

The lightweight checkpoint has the same identity boundary:

```ts
interface SessionStreamCheckpoint {
  sessionId: string;
  generationId: string;
  appliedSeq: number;
  updatedAt: number;
  summary: SessionStreamSummary;
}
```

An old terminal generation remains addressable while it awaits persistence or reconciliation even if a new active generation has started for the same session. Control summaries and notifications are reduced into the message's generation-keyed document first. Only the generation named by `activeGenerationBySession` may update the session's current sidebar phase; an old generation may still emit its own completion or persistence notification but cannot overwrite the new generation's running state.

The reducer appends chunks and updates keyed records. It does not concatenate an ever-growing string for every token, rebuild every block array, or store the same tool data simultaneously in several snapshot fields. A read-only `SessionStreamView` is materialized only for the foreground consumer.

The module has two publication paths:

- Summary subscribers are notified only when phase, approval, question, completion, or another summary field changes.
- The foreground subscriber is notified after an atomically applied foreground batch. Applying a background batch updates its checkpoint without entering React reconciliation.

Only the active generation of the foreground session may cause ChatView, Markdown, reasoning, and tool block rendering. Switching the foreground selector causes one initial publication from that generation's local document and later publications for catch-up batches. Waiting generations remain non-rendering reconciliation records.

## Long-content rendering

Protocol efficiency does not remove the cost of creating a large DOM tree when opening a long conversation. Message and work-process rendering should use windowing:

- render the visible range plus a modest overscan region;
- replace off-screen completed messages with measured placeholders;
- keep the active streaming tail mounted;
- read complete content for copy, export, and search from the stream document or persisted message model, never from mounted DOM;
- preserve scroll anchoring when placeholders change height.

Windowing is part of the performance outcome but is separable from the transport migration. The transport and reducer must be correct without it; the target switch latency for long sessions requires it before the work is considered complete.

## Backpressure

The data and control connections have independent TCP send buffers. This is required: prioritizing a signal in an application queue on the data connection cannot move it ahead of bytes already accepted by that connection.

Subscriptions never call `WebSocket.send` directly. A connection-level `DataSendScheduler` is the sole writer and owns the global byte budget, one in-flight application send, and four queues:

1. foreground replay or recovery chunks;
2. foreground live batches;
3. background frames whose one-second delivery deadline has aged due;
4. ordinary background batches, selected with deficit round-robin across sessions.

The scheduler always drains the highest eligible class first. Foreground replay is not interleaved with ordinary background traffic. To prevent permanent background starvation, at most one aged background frame may be admitted between foreground live frames, never between foreground replay frames. Deficit round-robin and a per-session queued-byte cap prevent one background session from monopolizing the background class.

Every encoded data frame is at most 64 KiB, with a lower payload target that leaves room for protocol metadata. Oversized text, reasoning, and tool output are split into separately sequenced chunk events at registry ingestion, before replay retention or delta coalescing. Recovery snapshots use independently scheduled `stream.snapshot-chunk` frames; no monolithic snapshot or tool-output frame may enter the socket. Exact limits remain named constants and are verified against worst-case encoded metadata.

Immediately before every send, not merely when enqueueing, the scheduler rechecks the shared WebSocket's `bufferedAmount`, the frame's subscription epoch, and the global/per-subscription byte budgets. Below the soft threshold it sends one frame and waits for its callback before selecting again. Above the soft threshold it sends nothing and coalesces only still-unsent compatible operations. Exceeding a subscription's queued-byte or wait bound replaces only that subscription epoch and schedules `stream.resync-required`. If the socket's already-buffered bytes remain above the hard threshold past the transport deadline, the connection itself is unhealthy: close it once, apply bounded reconnect backoff, and recreate all subscriptions foreground-first.

The 64 KiB frame cap bounds unavoidable head-of-line delay from a background frame already accepted by TCP. Scheduler thresholds and budgets are implementation constants selected and verified by stress tests. Pending memory has hard connection-wide, per-priority, per-client, and per-session bounds. A slow renderer must not cause unlimited server memory growth.

The control connection carries only bounded generation, lifecycle, persistence, and acknowledgement messages. Every critical signal declares a deadline 250 ms after registry observation. Delivery means the renderer has processed the signal, updated the summary/notification state, and returned `stream.signal-ack`, not merely that the server called `send`. If the socket is not open, `bufferedAmount` exceeds the control hard limit, or the matching acknowledgement is absent at the deadline, the server closes that control connection instead of adding more messages. The renderer reconnects immediately with bounded exponential backoff, and the server reconstructs current actionable state. Thus a healthy local path has a measurable end-to-end deadline; process suspension, renderer event-loop stalls, and connection failure trigger explicit timeout and recovery rather than a false immediate-delivery guarantee.

After `stream.resync-required`, the renderer replaces that session subscription's epoch and requests catch-up from its last applied sequence on the same shared connection. The server replays starting exactly at the renderer's `appliedSeq`, or falls back to a snapshot. No content is silently treated as applied merely because an intermediate delivery queue was discarded or its WebSocket send callback succeeded, and no unrelated session is reconnected.

## Replay retention and recovery

The registry retains canonical sequenced events by both age and encoded size, not only event count. The implementation should guarantee at least five minutes of replay history under normal output while enforcing a maximum of 8 MiB per active session. If the byte cap is reached first, old events may be evicted; affected clients recover through a snapshot.

Reconnect recovery order is:

1. foreground session;
2. sessions with outstanding permission or question state;
3. other running background sessions.

For each tracked session, the renderer first requests its control inventory. It reconstructs the active-generation pointer and every unreconciled generation from that response, including generations absent from renderer memory. It then sends the active generation's data checkpoint `(generationId, subscriptionEpoch, appliedSeq)` and reconciles persisted old generations directly from their durable proofs. A generation mismatch creates a new document and changes `activeGenerationBySession`; it does not delete the old document. For a matching data subscription, the server uses the `replaying` send barrier: it captures a head under the subscription lock, serializes the retained interval, queues later events in `postReplayEvents`, and only then resumes live delivery. The renderer uses the same generation, epoch, and continuity rules for initial subscription, mode changes, catch-up, and reconnect.

## Lifecycle and memory ownership

- The renderer retains one normalized document per live or unreconciled `(sessionId, generationId)`, plus one active-generation pointer per session. Switching paints only the active generation.
- A completed, failed, or stopped execution sends its control signal immediately and flushes its final ordered state, but terminal does not imply persistence.
- Registration returns a generation handle shared with both tee consumers. The registry resolves `terminalObserved` with that generation's terminal sequence only after its branch has reduced the terminal event. The collector awaits `terminalObserved`, generates an immutable `commitToken`, and commits the authoritative messages together with a persisted-proof row `(sessionId, generationId, committedThroughSeq = terminalSeq, commitToken, reconciledAt = NULL)` in the same database transaction. The proof table is uniquely keyed by `(sessionId, generationId)`. There is no committed-message state in which the proof is absent.
- Only after that transaction succeeds does the collector call `StreamRegistry.markPersisted(proof)`. This method merely publishes an already durable fact; it is not the authority that creates the proof. If the process exits after commit but before publication, a control reconnect or generation-state query reads the proof row from the database and emits the same idempotent `stream.persisted` message.
- On `stream.persisted`, the renderer reads the generation-scoped persisted messages and commit token. After the response matches both `generationId` and `commitToken`, covers `committedThroughSeq`, and the UI cache has reconciled successfully, it sends `stream.reconciled`. The server atomically updates that proof row to set `reconciledAt`, conditional on the same generation and commit token, and acknowledges the update. Only after that durable acknowledgement may the renderer release the generation's live document and the server garbage-collect its retained state. Releasing an old generation never changes a newer `activeGenerationBySession` entry.
- Both reconciliation update and acknowledgement are idempotent. If the acknowledgement is lost, the renderer retries `stream.reconciled` with the same commit token; the server reads the already-reconciled row and returns the same durable acknowledgement. Mere absence from a later inventory is not treated as an acknowledgement by a renderer that is still holding the document.
- If the combined messages-and-proof transaction fails, the registry emits `stream.persist-failed`, retains the live document and replay source, and retries or exposes a recovery action. The UI may show the execution as terminal, but must not pretend its history is committed.
- The server retains the terminal generation's snapshot/replay through a bounded in-memory grace period (at least five minutes). Durable unreconciled proof rows do not expire: after registry eviction or process restart they remain discoverable through the control inventory and can reconcile directly from persisted messages. Only a proof row with durable `reconciledAt` is omitted from future inventories.
- The existing bounded recent-session message cache remains responsible for fast navigation among completed sessions.
- Replay logs live only in the server process and are not duplicated in the renderer.
- Active output is never silently truncated. Memory use remains proportional to necessary active content, but duplicate representations and repeated whole-state serialization are removed.

## Error handling

- **Duplicate messages:** ignore already applied batches and already notified `(sessionId, generationId, eventId)` tuples.
- **Delayed previous generation:** discard it even if its sequence would otherwise be contiguous; never mutate or notify the current generation.
- **Sequence gap:** preserve the last valid document, replace only its subscription epoch, and request catch-up from the last applied sequence; do not apply a partial batch or trust `sentThroughSeq`.
- **Expired replay:** replace the document with a server snapshot captured at a declared sequence.
- **Malformed delta:** reject the complete batch, replace only its subscription epoch, and request recovery; do not advance `appliedSeq` or reconnect healthy sessions.
- **Shared transport failure during catch-up:** recreate every data subscription with a fresh epoch and restart each from its own last atomically committed sequence, using foreground-first ordering and bounded exponential backoff.
- **Session completes while backgrounded:** signal immediately on control, flush the terminal batch on data, wait for generation-scoped persisted proof and successful cache reconciliation, then release live state.
- **Control deadline exceeded:** close and reconnect the control socket, then reconstruct current actionable state; do not queue it behind content.
- **Persistence fails or is delayed:** retain the live document and expose terminal-but-uncommitted state until a valid `stream.persisted` proof arrives.
- **Renderer or server restart after database commit:** the control inventory returns every proof row with `reconciledAt IS NULL` and republishes its persisted state even if the pre-crash registry never observed `markPersisted` or the renderer lost all checkpoints.
- **Server restart before database commit (approved extension):** startup persists `interruptedAt` for every uncommitted generation and atomically advances its session inventory revision. Inventory exposes `state: interrupted`, the original nullable terminal sequence, and no persisted proof. The active pointer remains available for displaying its last checkpoint until the next generation starts. Renderer cancels that generation's recovery timer, fragment/snapshot assembly and data subscription, rejects late data, and retains its received content and applied sequence with an error presentation. It never fabricates terminal events or acknowledges reconciliation. The control channel reconstructs a stable failed signal with `reason: server-restart`, original interruption time, and a fresh 250 ms delivery deadline; duplicate notifications are suppressed, and an old generation's notification cannot overwrite the new active summary. A renderer restart can rediscover the interruption but cannot recover content that existed only in the crashed renderer. Interrupted rows remain discoverable until session removal; no automatic content deletion is introduced.
- **Permission resolves before delayed content arrives:** signals update the summary immediately; canonical ordered events later converge the document without generating duplicate notifications.
- **Protocol mismatch:** stop live synchronization and request reload. Never run legacy high-frequency snapshots alongside v2.

## SDK session storage integration

`zerone-agents/agent-sdk#4` proposes a pluggable storage interface for authoritative normalized transcripts. It is complementary but not a dependency of this design.

The seams remain separate:

```text
LiveStreamSync       running state, transient deltas, replay, UI checkpoints
SessionStorage       committed SDK transcript, resume, fork, rollback, delete
```

When the SDK capability becomes available, Zerone can supply a `SqliteSessionStorage` adapter. At safe message boundaries, the SDK stores normalized transcript data using Zerone's database transaction, backup, permission, and locking policies. UI rendering blocks remain a presentation model and are not passed to the SDK as transcript messages.

Recovery then composes three layers:

1. committed history from SDK `SessionStorage` in SQLite;
2. an in-progress stream from `StreamRegistry` checkpoint and event replay;
3. a renderer `StreamDocument` as the disposable UI projection.

An application crash may lose only the uncommitted tail after the latest safe checkpoint. Resume, fork, and rollback use the same authoritative transcript backend once the SDK interface exists. Live synchronization can ship first without later protocol replacement.

## Testing strategy

### Reducer and protocol tests

Exercise the public `LiveStreamSync` interface with deterministic timers and messages:

- contiguous batches apply atomically;
- every batch and operation span is contiguous and covers its declared range exactly;
- duplicate batches are idempotent;
- gaps and overlaps do not partially mutate state;
- malformed events do not advance the sequence;
- consecutive content deltas coalesce without crossing structural events;
- an omitted structural sequence, invalid coalesced span, or generation mismatch rejects the complete batch;
- immediate signals update summaries without advancing content sequence;
- duplicate signals notify once;
- delayed batches and signals from a prior generation are ignored after the same session starts again;
- a new active generation can coexist with an older terminal generation awaiting reconciliation;
- reconciling and releasing an old generation cannot delete or change the new active document or sidebar state;
- terminal state does not release a document before a matching persisted proof and successful reconciliation;
- persistence failure retains recoverable live state;
- messages and persisted proof commit atomically, and restart between transaction commit and in-memory publication reconstructs the proof from the database;
- renderer restart discovers the active generation and every older proof with `reconciledAt IS NULL`, then durably reconciles each one;
- registration, terminal, persisted, and reconciled transitions push strictly increasing complete inventory revisions;
- a delayed lower inventory revision cannot roll `activeGenerationBySession` back, while equal-but-different content is rejected;
- switching foreground enters `replaying`, serializes replay batches, queues concurrent events in `postReplayEvents`, and resumes `live` only after a contiguous drain;
- replay chunks, post-replay events, and ordinary live batches cannot interleave even when events arrive during every send callback;
- explicit catch-up from renderer sequence 50 replays from 51 even when the abandoned connection's `sentThroughSeq` is 100;
- replacing one subscription epoch drops its old in-flight batches without reconnecting or replaying healthy sessions on the shared data connection;
- connection scheduling sends foreground replay before queued background content, enforces the frame cap, and fairly rotates background sessions;
- oversized tool output and recovery snapshots are chunked into bounded frames and reconstruct exactly;
- subscription-local replay failure replaces only that subscription epoch; an actual shared transport failure recreates all epochs on a new data connection;
- completed sessions release documents, subscriptions, and timers after reconciliation;
- recovery snapshots replace invalid checkpoints and resume at the declared sequence.

Tests should assert observable state, notifications, outgoing protocol messages, and resource counts through module interfaces. They should not depend on private Map layouts.

### Integration tests

Run a real `StreamRegistry` and `StreamSyncServer` through independent in-memory data and control WebSocket adapters:

1. start four simultaneous sessions;
2. generate text, reasoning, tool-use, tool-result, question, permission, and terminal events;
3. repeatedly change the foreground session;
4. inject per-subscription backpressure, a saturated global send buffer, queued oversized background tool output, shared data transport failure, control-channel failure, reordered inventory updates, duplicate delivery, sequence gaps with `sentThroughSeq` ahead of renderer state, slow replay sends, events arriving during replay, persistence delay/failure, renderer restart with multiple unreconciled generations, a crash immediately after the atomic commit, replay expiration, overlapping generations for one session, and late messages from a previous generation;
5. compare every final renderer document with the authoritative server snapshot.

Every session must converge exactly. Under a healthy connection and responsive renderer, critical control delivery must complete within 250 ms and notify exactly once. Saturating the data connection must not delay control delivery; failing the control connection must exercise state reconstruction.

### UI tests

Playwright covers four concurrent streaming sessions:

- background permission and question events immediately update the sidebar and notification UI;
- selecting a background session shows cached content without a loading state;
- catch-up converges to the server state;
- background content does not commit ChatView renders;
- a long session mounts only the visible message/block window;
- hiding and restoring the Electron window does not lose events.

### Performance fixture and acceptance criteria

Use a deterministic recorded runtime-event fixture rather than live providers. Compare the legacy implementation and v2 under identical event timing on an M5 MacBook Air with 16 GB unified memory.

- Four simultaneous streams with one foreground session.
- Healthy background checkpoint age is at most 1,000 ms.
- Cached first paint after selecting a session is at most 50 ms.
- Catch-up latency is at most 300 ms at p95.
- Each applied foreground batch causes at most one React publication.
- Background content causes zero ChatView commits.
- Encoded transport bytes grow approximately with new delta bytes, not accumulated transcript length.
- WebSocket pending memory remains below its configured hard bound.
- Every encoded data frame is at most 64 KiB, and the connection scheduler checks `bufferedAmount` immediately before every send.
- Critical control sends meet the 250 ms deadline while the data connection is saturated.
- Reusing a session ID never admits messages from its previous generation.
- Starting a new generation does not evict an older unreconciled document, and reconciling the old one does not affect the new one.
- Foreground catch-up produces one contiguous replay-then-live sequence with no interleaved batches or redundant catch-up request.
- Explicit catch-up always begins at the renderer's declared `appliedSeq`, regardless of the abandoned connection's `sentThroughSeq`.
- Repeated gaps in one background session replace only its epoch and do not reconnect, replay, or delay the foreground session; foreground catch-up remains within the 300 ms p95 target.
- A maximum-sized background frame already accepted by TCP does not cause foreground catch-up to exceed the 300 ms p95 target; queued background frames never overtake foreground replay.
- No live document is released before its generation-scoped persisted proof is read and reconciled.
- Restart after an atomic messages-and-proof commit still reconstructs and publishes `stream.persisted`.
- A renderer with no memory state discovers and reconciles every proof row whose `reconciledAt` is null, including non-active generations.
- Inventory updates cannot regress active generation under deliberately reordered delivery.
- After sessions complete and reconciliation finishes, live documents, subscriptions, timers, and pending queues return to baseline.
- Renderer CPU under the four-stream fixture decreases by at least 60 percent relative to the legacy implementation.

Absolute CPU and temperature are diagnostic observations rather than CI verdicts. The regression gate uses the deterministic before/after fixture, transport byte counts, React commit counts, queue bounds, and latency measurements.

## Migration plan

1. Define generation-scoped protocol v2 messages, revisioned generation inventory, per-subscription epochs, bounded snapshot chunks, independent data/control handshakes, and a pure incremental reducer.
2. Add deterministic reducer and protocol contract tests.
3. Implement `StreamSyncServer` delta operations, control signaling, replay, delivery deadlines, bounded frames, and the foreground-first connection scheduler behind the v2 handshake.
4. Implement renderer `LiveStreamSync`, generation-keyed documents, and the active-generation index.
5. Move sidebar lifecycle consumers and ChatView foreground consumption to the new interface.
6. Add session mode changes, the replay/post-replay send barrier, subscription-local epoch recovery, foreground-first transport reconnect recovery, and old-generation rejection.
7. Add the atomic messages-and-persisted-proof transaction, durable reconciliation state, database-backed inventory/proof reconstruction, registry publication, and renderer reconciliation acknowledgement.
8. Add long-content windowing and performance instrumentation.
9. Run correctness, adversarial recovery, and four-stream performance tests.
10. Delete legacy periodic full-snapshot delivery and redundant renderer stream state.
11. Verify packaged Electron behavior with App Nap both enabled and disabled; semantics must remain unchanged.

The migration must not leave the old full-snapshot timer active beside v2. The final code has one live synchronization path and one snapshot recovery path.

## Success criteria

The design is successful when four or more concurrent sessions can continue working while the foreground UI remains responsive; background permissions, questions, failures, and completions reach a healthy renderer over the control channel within 250 ms; switching sessions paints cached content without loading and converges within 300 ms; reused session IDs cannot mix generations; terminal live state survives until persisted reconciliation; every coalesced delta proves sequence coverage; transport work scales with new output; and no configuration or semantics are removed from the App Nap feature.
