# Multi-session Live Stream Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace cumulative multi-session snapshots with generation-safe, prioritized delta synchronization while preserving immediate lifecycle notification and crash-safe reconciliation.

**Architecture:** `StreamRegistry` owns generation-scoped canonical events; SQLite owns durable generation inventory and persistence proofs; `StreamSyncServer` exposes independent control/data channels; a single data scheduler emits bounded foreground-first frames. Renderer `LiveStreamSync` maintains `(sessionId, generationId)` documents and publishes only the active foreground generation.

**Tech Stack:** TypeScript, Next.js 16, Electron 43, React 19, `ws`, `better-sqlite3`, Node test runner, Playwright.

**Spec:** `docs/superpowers/specs/2026-09-03-multi-session-live-stream-sync-design.md`

## Global Constraints

Latest CPU mixed-workload rerun after word-level Markdown animation: all four sequences converged and foreground final content rendered; TaskDuration was 15.11 s legacy versus 1.85 s delta (87.7% reduction). This clears the component mixed-workload target, not full application or packaged App Nap acceptance.

- Protocol version is exactly `2`; never run legacy snapshots and v2 simultaneously.
- Data frames are at most 64 KiB; foreground batches target 50–100 ms and background batches at most 1,000 ms.
- Healthy control delivery is acknowledged within 250 ms; foreground catch-up is at most 300 ms p95.
- Identity is `(sessionId, generationId)`; recovery identity additionally includes `subscriptionEpoch`.
- `inventoryRevision` is durable and monotonic per session; messages and persisted proof commit atomically.
- Keep App Nap semantics unchanged and add no user-facing copy unless both Chinese and English i18n keys are supplied.
- Preserve unrelated worktree files.

## File map

### Bounded packaged stress and idle rendering — 2026-09-09

`scripts/smoke-packaged-native.mjs .../Zerone.app --stress --cycles=24` passed
24 four-session cycles (96 completed streams), including a 10 MiB background
tool output, in 176 seconds. Every cycle ended with zero registry generations and
source controllers. Renderer post-GC heap: 20.9 MiB baseline, 31.8 MiB after the
large output, 22.1 MiB next cycle, 25.1 MiB after 24 cycles of appended history,
and 15.1 MiB after full navigation to settings. Server RSS also fell from its
310 MiB sampled peak to 163 MiB at the end. Completed-chat DOM remained at
2300–2328 nodes / 445–450 listeners. This is evidence of release and bounded
retention in this workload, not a long-duration leak-free certification.

The large-output cycle transferred 10,960,976 data bytes in 1319 frames, maximum
10,029 bytes, through the actual application sockets. Overall 96-switch driver
p95 was 155.8 ms. The large-output first switch took 359 ms externally. A follow-up
renderer-instrumented run measured 217 ms click-to-marker-paint (385 ms externally)
for that switch, and 45–65 ms for other selections; marker paint is not an exact
full-document catch-up proof or a statistically sufficient cached-paint gate.

Idle diagnostics found two infinite loading animations (model placeholder and
closed preview spinner) in the account-without-model fixture. GPU-process CPU
was 49–52% of one core with software rendering, versus 13.6% with the existing
hardware-acceleration setting enabled only in a temporary profile. Pausing Web
Animations in the same isolated renderer reduced it to 3.8–4.2% software / 1.2%
accelerated. These are CPU seconds, not GPU utilization or measured watts. The
accelerated run reported nominal thermal state; one later software run included
fair state, but serial runs and ambient workload do not establish thermal causality.
No production acceleration default, animation policy, App Nap setting or user
profile changed. Still required: realistic configured-model idle validation,
isolation of the closed preview's contribution, longer-duration/thermal coverage,
and remaining full-app performance criteria.

Reports (each profile contains `stress-report.json` and per-cycle samples):

- `/private/var/folders/c7/_pty5pcs77nbzvxy66h7fwk80000gn/T/zerone-native-acceptance-HbuwI2` — 24-cycle retention and software baseline.
- `/private/var/folders/c7/_pty5pcs77nbzvxy66h7fwk80000gn/T/zerone-native-acceptance-O4fwsi` — accelerated rendering and paused-animation control.
- `/private/var/folders/c7/_pty5pcs77nbzvxy66h7fwk80000gn/T/zerone-native-acceptance-BpokQt` — software paused-animation control.
- `/private/var/folders/c7/_pty5pcs77nbzvxy66h7fwk80000gn/T/zerone-native-acceptance-puhqa7` — renderer paint instrumentation and repeated software control.

### Packaged application acceptance — 2026-09-09

The native main/preload/server/UI now run with a guarded temporary profile via
`scripts/smoke-packaged-native.mjs .../Zerone.app --chat`; no real login credentials
or user data are used. Authentication/cloud sync and SDK input are fixtures;
transport, lifecycle, persistence and rendering are real. See
`scripts/fixtures/README.md` for scope and reproduction.

This exposed a real packaged boundary defect: module-local, connection-keyed
inventory buses do not join independently bundled instrumentation/routes with
separate SQLite handles. Two regression tests failed with zero notifications.
The bus is now process-global and keyed by canonical database file, with isolated
in-memory databases, ordered post-commit publication and idle listener cleanup.
The same real packaged repro now passes: 100 historical rows, 4 mounted message
regions, 4 concurrent streams, 8 route switches (63–126 ms driver click-to-visible,
not cached-paint timing), and all 4 durable reconciliation ACKs. Screenshot review
confirms the final answer is retained after reconciliation. Report:
`/private/var/folders/c7/_pty5pcs77nbzvxy66h7fwk80000gn/T/zerone-native-acceptance-W5BaUB/report.json`.
Repeated testing exposed another race: a late `stream-status` HTTP response
replaced already-applied replay with an empty reconnect placeholder. The native
fixture now delays that response by 300 ms and checks content after arrival;
the original hook fails this assertion. Re-reading the current store before
publishing a fallback fixes it. The final report includes this regression.
Native power checks verify both keepalive settings and own-process macOS
assertions; the shared streaming lock is released after the final session.
Unit suite: 1255/1255; production build/NFT/signature checks pass. This closes
basic packaged UI and native power-policy smoke, not long-duration memory/thermal
measurement, full-app CPU comparison, or heavy-output packaged acceptance.

### Implemented correctness extension — restart before commit

The user approved explicit interruption for a generation lost before commit. Startup now durably records `interrupted_at` and advances inventory revision for uncommitted rows, leaving committed proofs intact. Renderer cancels replay and fragment assembly, preserves applied content/sequence, shows localized interruption copy, and receives a reconstructable control notification. Old-generation notifications cannot change a newer generation's summary. No persistence proof or reconciliation ACK is synthesized. `scripts/repro-uncommitted-stream-restart.ts` now passes through the actual startup entry: 0 resyncs / 0 catch-ups in 750 ms, versus the original 3 / 2. Native regression verifies idempotence, closed/reopened SQLite recovery and forbidden resurrection; browser regression verifies both empty and populated interrupted views. `npm test`: 1253/1253; lint: no errors, four existing warnings. Full application/native App Nap acceptance remains open. Detailed steps: `2026-09-09-interrupted-stream-recovery.md`.

### CPU hotspot verification — word-level streaming animation

Mixed-workload extension: run `node scripts/benchmark-stream-cpu.mjs /private/tmp/zerone-stream-baseline-HpYi0q/checkout 32 mixed`. Both implementations receive identical English/Chinese text, reasoning, and a 10 MiB background tool output. Two converged runs showed 85.6% and 87.7% renderer TaskDuration reduction. The legacy snapshot retains only 5,000 tool-output characters; delta retains 10,485,760, so the report explicitly exposes that semantic difference. Latest delta frame maximum was 17,881 bytes and socket buffered peak 8,320 bytes; CPU reduction ≥60%, frames ≤64 KiB, and buffered bytes <256 KiB are executable assertions. Artifacts: `/var/folders/c7/_pty5pcs77nbzvxy66h7fwk80000gn/T/zerone-stream-cpu-NjdCRk/report.json`. The baseline harness now implements the production 5-second heartbeat and initial/reconnect snapshot restore. Earlier high-load nonconvergence without these behaviors was a fixture omission, not evidence of a product defect. The last legacy run reconnected once and recovered; delta used one connection with no reconnect. Full application UI/native power behavior remain outside this harness.

The apparent `scrollTop` hotspot was predominantly pending style work, not scrolling math: the pre-fix delta run spent 2.13 s recalculating styles versus 0.18 s in layout. Lobe Markdown defaults to an animated span per character. `MarkdownContent` now selects its supported `word` granularity (including Intl.Segmenter-based CJK segmentation), preserving fade-in while reducing animated nodes. The browser regression failed on the original character mode (251 nodes for 251 characters) and passed after the change. Two converged historical comparisons measured approximately 78.4% TaskDuration reduction; the independent rerun is at `/var/folders/c7/_pty5pcs77nbzvxy66h7fwk80000gn/T/zerone-stream-cpu-6pkOfV/report.json` with both CPU profiles and screenshots. Style recalculation fell to 0.60 s. The benchmark now reports layout/style/script counters. Verification: 1249 unit tests, 21 browser runs, typecheck, targeted lint, and diff checks pass. No change to App Nap or automatic scrolling behavior was retained.

### Execution checkpoint — 2026-09-08

- Implemented: generation/proof SQLite transactions and post-commit inventory publication; generation-scoped registry retention; exact-generation message reads; independent control subscription, signals, and ACK deadlines.
- Implemented: bounded canonical event fragments preserving original runtime payloads; delta frame packing and atomic fragment decoding; data-role WebSocket routing; foreground-prioritized shared scheduler; per-subscription epoch recovery, replay barriers, snapshot recovery, and transport stall detection.
- Task 3 refinement: split the encoded original event into singleton `runtime_fragment` events rather than changing raw tool-output boundaries. Reassembly preserves progress JSON and newline semantics. The collector still receives the original SDK events.
- Implemented: shared append-only text/reasoning/tool-output state (including child tasks), generation document reducer, and transport-independent renderer sync core. The core rejects stale/conflicting inventories, isolates recovery epochs, only publishes foreground views, and waits for exact-proof cache reconciliation plus durable ACK before release.
- Implemented: production renderer dual-WebSocket adapter, session-manager/store integration, event-driven foreground subscription replacing the 100 ms UI polling timer, immediate control-driven sidebar/notification updates, and exact-proof cache reconciliation. Cache merges preserve newer optimistic messages and re-read concurrent cache updates. Adapter tests cover foreground-only content publication, control ACK ordering, independent reconnect, stale socket rejection, and disposal during pending connection setup.
- Implemented: removed the legacy cumulative snapshot WebSocket sender, chat subscription client API, and wire type. Cron/filesystem retain a separate resource connection, now closed with its heartbeat/reconnect timers when no subscriptions remain. Tests exercise v2 generation/epoch unsubscribe isolation and reject the removed subscription path.
- Implemented: durable generations no longer expire on a fixed GC deadline. They release on database-confirmed reconciliation; explicit session removal clears all terminal generations and their listeners, and asynchronous completion after registry disposal cannot recreate retention subscriptions.
- Verification checkpoint: `npm test` now exits naturally with 1244/1244 tests passing (about 12 seconds), including generation retention and process-exit regressions. The prior full run's 1240 assertions passed but required manually terminating three idle test processes; diagnosis found a referenced bridge rate-limiter maintenance interval. That interval now uses `unref()` while retaining its cleanup behavior. Typecheck and targeted lint pass; the previous repository-wide lint had four existing warnings.
- Implemented initial long-content windowing: completed message rows and work-process entries use measured placeholders with 600 px overscan; the live tail, active search target, focused controls, and text selections remain mounted. Heights have a bounded cache; copy/export still use the complete message model. Search-matched message bodies bypass inner windowing for reliable highlighting.
- Windowing verification: four isolated Chromium tests exercise the real `MeasuredWindow` component and `use-stick-to-bottom` integration with 200 rows, measured-height preservation, focused input retention, and repeated search-style navigation. Run with `npx playwright test --config playwright.stream.config.ts`. These are component fixtures, not proof of complete application rendering or performance acceptance. The full unit suite still passes 1244 tests.
- Added shared four-session deterministic input with a 10 MiB background tool output and live/replay integration tests using the real registry, scheduler, fragment/snapshot codecs, and renderer documents. Tests compare every JSON-representable final field, require unique display block IDs and nonduplicated segment content, and enforce the 64 KiB frame bound. They do not measure renderer CPU, first paint, or catch-up p95.
- The integration fixture exposed replay-time block ID/duration drift and repeated earlier text in alternating text/reasoning segments. Registry-assigned projection clocks and separate block segment buffers fix these at the shared reducer boundary; raw collector events are unchanged. Verification after these fixes: 1248/1248 unit tests, typecheck, targeted lint, production Turbopack build, and NFT trace check pass.
- Added real `MessageList` browser fixtures using compiled project styles. Search assertions require the previously windowed target to enter the viewport and contain its highlight; copy reads the complete model. Screenshot verification exposed competition between search navigation and the bottom lock on height changes. Search now explicitly releases that lock before positioning the target. The six windowing/copy/search tests passed three consecutive runs.
- Added `LiveStreamSync` → `MessageList` four-generation browser coverage with the shared 10 MiB fixture. Ninety additional background batches caused zero additional view publications and zero React commits; permission signals notified once and acknowledged twice when duplicated; the full 10 MiB tool output survived decoding. Maximum frame size was 65,446 bytes. On the locally verified Apple M5 / 16 GiB host, five isolated runs measured cached selection through two animation frames at 22.2–34 ms, with visible content asserted afterward. These are renderer-component measurements, not WebSocket catch-up, application-shell, packaged Electron, or legacy CPU comparison evidence. Encoding runs inside the fixture and is not a renderer CPU baseline.
- Still required: full application windowing integration/visual verification, real-transport four-session performance gates (including 300 ms p95 catch-up and 60% CPU reduction), packaged-app/App Nap and adversarial acceptance. The overall optimization is not complete.
- Added real localhost TCP regression using independent `ws` control/data sockets, the registry, scheduler, `ControlDelivery`, and `LiveStreamSync`. With data reads paused and a 10 MiB replay queued, control ACK completed in 2.4 ms without another data frame being consumed. Twenty foreground promotions measured 6.5 ms p95 in the focused run; all four documents converged and the large output remained complete. This test runs client and server in one Node/Electron process, so it proves real socket isolation and replay behavior but not browser event-loop or packaged-application performance. The renderer fixture now also selects the large-output session before any diagnostic view read can prewarm its cache: three runs measured 18.9–19.8 ms through two animation frames.
- Packaged `zerone-cloud` arm64 locally with `npm run electron:pack -- --dir --mac --arm64 --publish never -c.directories.output=/private/tmp/zerone-stream-pack-f0Cdzt`. Build and strict signature verification passed; no artifact was published. `node scripts/smoke-packaged-stream.mjs /private/tmp/zerone-stream-pack-f0Cdzt/mac-arm64/Zerone.app` passed using the packaged executable and standalone resources with a fresh temporary SQLite directory: both keepalive setting values persisted, two sockets connected, control inventory and missing-generation data resync returned correctly. The script terminates its server and preserves the temporary data directory for diagnostics. Full main-process launch was deliberately not performed because `electron/main.ts` overrides `ZERONE_DATA_DIR` with the user's `~/.zerone`; safe main-process data isolation and actual App Nap on/off behavior remain unverified. This server smoke must not be reported as full packaged UI acceptance.
- CPU diagnosis harness: `node scripts/benchmark-stream-cpu.mjs /private/tmp/zerone-stream-baseline-HpYi0q/checkout` compares the actual historical registry/client/store/MessageList at `737b007` with current registry/sync/MessageList using identical dependencies, real sockets, and 40 text rounds at 100 ms. The legacy server snapshot cadence is reproduced in the harness; this is not the full application and excludes the 10 MiB tool fixture. Reports and Chrome CPU profiles are generated in temporary directories. A convergence barrier is mandatory: the earlier fixed-wait measurement was invalid because only part of the input had been applied. Two converged runs with 32 paragraph repeats measured roughly 30–38% renderer TaskDuration reduction (transport 4,359,364 → 140,675 bytes), below the required 60%. Profile `/var/folders/c7/_pty5pcs77nbzvxy66h7fwk80000gn/T/zerone-stream-cpu-VpnqNH/delta.cpuprofile` attributes about 2.34 seconds to `use-stick-to-bottom` scrollTop reads, versus smaller Markdown traversal costs. An experiment changing resize follow to instant did not demonstrate an improvement and was reverted. The optional paragraph-repeat argument `800` preserves the high-throughput case that failed legacy convergence. CPU acceptance remains open; investigate scrolling/layout with a controlled component-level repro before changing behavior.

- Create `src/lib/live-stream/protocol.ts`: v2 wire types, constants, validators, encoded-size checks.
- Create `src/lib/live-stream/delta-reducer.ts`: pure normalized document reducer.
- Create `src/lib/live-stream/data-send-scheduler.ts`: sole data-socket writer and priority/fairness policy.
- Create `src/lib/live-stream/sync-server.ts`: control/data subscriptions, epochs, replay barriers, inventory pushes.
- Create `src/lib/live-stream/sync-client.ts`: renderer documents, inventory revisions, catch-up, reconciliation.
- Create `src/lib/db/stream-generations.ts`: durable lifecycle, inventory revision, proof and reconciliation operations.
- Modify `src/lib/db/migrations.ts`, `src/lib/db/index.ts`: schema and exports.
- Modify `src/lib/stream-registry.ts`, `src/lib/stream-registry/types.ts`: generation handles and bounded canonical log.
- Modify `src/lib/ws-server.ts`, `src/lib/runtime-websocket-client.ts`: route v2 control/data traffic while retaining cron/filesystem behavior.
- Modify `src/app/api/chat/_stream-collector.ts`, `src/app/api/chat/route.ts`, `src/app/api/chat/compact/route.ts`: atomic proof persistence.
- Modify `src/app/api/chat/sessions/[id]/messages/route.ts`: generation-scoped reconciliation read.
- Modify `src/lib/stream-session-manager.ts`, `src/lib/session-stream-store.ts`: consume `LiveStreamSync` and remove legacy snapshots.

---

### Task 1: Freeze protocol contracts and pure validation

**Files:** Create `src/lib/live-stream/protocol.ts`; Test `src/__tests__/unit/live-stream-protocol.test.ts`.

**Interfaces:** Produces `StreamControlSubscribe`, `StreamGenerationInventory`, `StreamDeltaBatch`, `StreamSnapshotChunk`, `validateDeltaBatch()`, `encodedFrameBytes()`, `MAX_DATA_FRAME_BYTES = 64 * 1024`.

- [ ] **Step 1: Write failing contract tests** covering generation/epoch mismatch, contiguous operation spans, non-empty operations, monotonic snapshot parts, and a 64 KiB rejection:

```ts
assert.equal(validateDeltaBatch(batch, { generationId: 'g1', subscriptionEpoch: 'e1', appliedSeq: 4 }).ok, true);
assert.equal(validateDeltaBatch({ ...batch, fromSeq: 6 }, cursor).ok, false);
assert.ok(encodedFrameBytes(frame) <= MAX_DATA_FRAME_BYTES);
```

- [ ] **Step 2: Run** `npm run test:unit -- --test-name-pattern='live stream protocol'`; expect failure because the module is absent.
- [ ] **Step 3: Implement exact v2 discriminated unions from the spec and a validator that validates the complete batch before returning `{ ok: true, throughSeq }`; use `Buffer.byteLength(JSON.stringify(value), 'utf8')` for the wire limit.
- [ ] **Step 4: Run the focused test, `npm run typecheck`, and `git diff --check`; expect all pass.**
- [ ] **Step 5: Commit** `git add src/lib/live-stream/protocol.ts src/__tests__/unit/live-stream-protocol.test.ts && git commit -m "feat: define live stream v2 protocol"`.

### Task 2: Add durable generation inventory and proof transactions

**Files:** Create `src/lib/db/stream-generations.ts`; Modify `src/lib/db/migrations.ts`, `src/lib/db/index.ts`; Test `src/__tests__/unit/stream-generation-db.test.ts`.

**Interfaces:** Produces `registerStreamGeneration(sessionId, generationId, startedAt)`, `markGenerationTerminal(...)`, `commitGenerationMessages(proof, writeMessages)`, `listGenerationInventory(sessionId)`, `reconcileGeneration(sessionId, generationId, commitToken)`.

- [ ] **Step 1: Write failing DB tests** that restart the test DB after commit, observe the same proof, increment revisions on register/terminal/persist/reconcile, reject a stale token, and omit only durably reconciled rows.
- [ ] **Step 2: Run** `npm run test:unit -- --test-name-pattern='stream generation database'`; expect missing exports.
- [ ] **Step 3: Add canonical tables**:

```sql
CREATE TABLE IF NOT EXISTS stream_session_revisions(session_id TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS stream_generations(
 session_id TEXT NOT NULL, generation_id TEXT NOT NULL, state TEXT NOT NULL,
 started_at INTEGER NOT NULL, terminal_seq INTEGER, commit_token TEXT,
 committed_through_seq INTEGER, reconciled_at INTEGER,
 PRIMARY KEY(session_id, generation_id),
 FOREIGN KEY(session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE);
```

Implement every state mutation and revision increment in one `better-sqlite3` transaction; `commitGenerationMessages` must invoke `writeMessages` inside the transaction that writes proof columns.
- [ ] **Step 4: Run focused tests, `src/__tests__/unit/schema-version.test.ts`, typecheck, and `git diff --check`.
- [ ] **Step 5: Commit** `git add src/lib/db && git commit -m "feat: persist stream generation lifecycle"`.

### Task 3: Make StreamRegistry generation-scoped and chunk canonical events

**Files:** Modify `src/lib/stream-registry.ts`, `src/lib/stream-registry/types.ts`, `src/lib/stream-registry/apply-runtime-event.ts`; Test `src/__tests__/unit/stream-registry.test.ts`, `stream-registry-ws-forward.test.ts`.

**Interfaces:** `register(...)` returns `{ collectorStream, generation: { generationId, terminalObserved } }`; lookup/replay/subscribe methods take both IDs; events expose `generationId`, `seq`; content events never encode above the protocol payload target.

- [ ] **Step 1: Add failing tests** for two coexisting generations of one session, delayed old events, terminal promise ordering, byte/age retention, and a 200 KiB tool output split into consecutive events.
- [ ] **Step 2: Run the two registry test files; expect old session-keyed behavior to fail.**
- [ ] **Step 3: Replace `Map<string, ServerStreamState>` with composite keys plus `activeGenerationBySession`; generate IDs with `crypto.randomUUID()`, resolve `terminalObserved` only after recording terminal seq, and split oversized content before `recordEvent`.
- [ ] **Step 4: Run registry tests and typecheck; update existing callers only enough to consume the new return shape.
- [ ] **Step 5: Commit** `git add src/lib/stream-registry* src/__tests__/unit/stream-registry* && git commit -m "feat: scope stream registry by generation"`.

### Task 4: Atomically connect collector persistence to generation proof

**Files:** Modify `src/app/api/chat/_stream-collector.ts`, `src/app/api/chat/route.ts`, `src/app/api/chat/compact/route.ts`; Test `src/__tests__/unit/message-persistence.test.ts`.

**Interfaces:** `collectStreamResponse(stream, sessionId, generationHandle, telegramOpts, onComplete)` awaits `terminalObserved` and calls `commitGenerationMessages` once.

- [ ] **Step 1: Add failing tests** for commit-before-publish crash simulation, DB failure retaining an unreconciled generation, and normal proof values matching terminal seq.
- [ ] **Step 2: Run the message persistence test; expect signature/assertion failures.**
- [ ] **Step 3: Refactor `persistCollectedContent` to accept a transaction writer callback; await `generation.terminalObserved`, create one commit token, atomically write messages/proof, then call registry publication. Do not place notification delivery inside the DB transaction.
- [ ] **Step 4: Run focused tests, chat/compact route tests, and typecheck.
- [ ] **Step 5: Commit** `git add src/app/api/chat src/__tests__/unit/message-persistence.test.ts && git commit -m "feat: commit stream persistence proofs atomically"`.

### Task 5: Build delta reducer and generation-keyed renderer model

**Files:** Create `src/lib/live-stream/delta-reducer.ts`, `src/lib/live-stream/sync-client.ts`; Test `src/__tests__/unit/live-stream-sync-client.test.ts`.

**Interfaces:** Produces `LiveStreamSync` from the spec, `Map<sessionId:generationId, StreamDocument>`, `activeGenerationBySession`, `lastInventoryRevision`, and subscription epochs.

- [ ] **Step 1: Write failing public-seam tests** for atomic delta application, old revision rejection, equal-revision conflict, A/B coexistence, old reconciliation isolation, old epoch rejection, and foreground-only publication.
- [ ] **Step 2: Run the focused test; expect missing module.**
- [ ] **Step 3: Implement a pure reducer using chunk arrays/keyed maps; process complete inventory replacements before data; on gap/malformed input allocate a new epoch and emit `stream.catchup` from the unchanged `appliedSeq`.
- [ ] **Step 4: Run focused tests and typecheck.**
- [ ] **Step 5: Commit** `git add src/lib/live-stream/delta-reducer.ts src/lib/live-stream/sync-client.ts src/__tests__/unit/live-stream-sync-client.test.ts && git commit -m "feat: add incremental live stream client"`.

### Task 6: Implement replay barrier and connection-level scheduler

**Files:** Create `src/lib/live-stream/data-send-scheduler.ts`, `src/lib/live-stream/sync-server.ts`; Test `src/__tests__/unit/live-stream-sync-server.test.ts`, `live-stream-data-scheduler.test.ts`.

**Interfaces:** `DataSendScheduler.enqueue(frame, priority, sessionKey)`, `replaceEpoch(...)`, `startReplay(...)`; it is the only owner of `ws.send` for data.

- [ ] **Step 1: Write deterministic fake-socket tests** proving foreground replay precedes queued background frames, only one send is in flight, every send rechecks `bufferedAmount`, background uses deficit round-robin, epoch replacement cancels callbacks, and replay drains `postReplayEvents` contiguously.
- [ ] **Step 2: Run focused tests; expect missing modules.**
- [ ] **Step 3: Implement four priority queues, 64 KiB enforcement, per-session/global byte caps, aged-background admission, replay state, and snapshot chunk assembly metadata. Explicit catch-up starts exactly at renderer `appliedSeq`; same-epoch foreground promotion alone may use `max(appliedSeq, sentThroughSeq)`.
- [ ] **Step 4: Run scheduler/server tests, typecheck, and a fixture containing four streams plus a 10 MiB background tool output.
- [ ] **Step 5: Commit** `git add src/lib/live-stream src/__tests__/unit/live-stream-* && git commit -m "feat: schedule prioritized stream deltas"`.

### Task 7: Route dual-channel WebSockets and durable inventory updates

**Files:** Modify `src/lib/ws-server.ts`, `src/lib/runtime-websocket-client.ts`; Test `src/__tests__/unit/stream-registry-ws-forward.test.ts`, `runtime-websocket-client.test.ts`.

**Interfaces:** One control and one data connection; control pushes revisioned inventories and ACKs; cron/filesystem subscriptions retain their existing observable API.

- [ ] **Step 1: Add failing integration tests** for registration/terminal/persist/reconcile push order, reordered inventory rejection, 250 ms signal ACK timeout, one-session epoch replacement without reconnecting peers, and full reconnect only on transport failure.
- [ ] **Step 2: Run both focused files; expect legacy snapshot assertions to fail.**
- [ ] **Step 3: Delegate all chat data sends to `StreamSyncServer`; keep heartbeat/cron/filesystem routes intact; use separate URLs or handshake roles for control/data and reconstruct inventory from DB on every control subscribe.
- [ ] **Step 4: Run focused tests, all unit tests, typecheck, lint, and `git diff --check`.
- [ ] **Step 5: Commit** `git add src/lib/ws-server.ts src/lib/runtime-websocket-client.ts src/__tests__/unit && git commit -m "feat: serve live streams over dual channels"`.

### Task 8: Migrate UI consumption and delete legacy snapshots

**Files:** Modify `src/lib/stream-session-manager.ts`, `src/lib/session-stream-store.ts`, `src/components/chat/ChatView.tsx`, `src/components/chat/StreamingMessage.tsx`, `src/components/chat/MessageList.tsx`, `src/app/chat/page.tsx`; Test `src/__tests__/unit/session-stream-store.test.ts`, `src/__tests__/unit/message-list-stream-history.test.ts`.

**Interfaces:** UI reads summaries and the active foreground `SessionStreamView`; no background delta enters React state.

- [ ] **Step 1: Add failing tests** asserting zero ChatView publications for background content, immediate sidebar lifecycle updates, cached first paint, and release only after durable reconciliation ACK.
- [ ] **Step 2: Run focused UI/store tests; expect legacy snapshot updates.**
- [ ] **Step 3: Replace snapshot subscriptions with `LiveStreamSync`; remove duplicated arrays/strings and the 100 ms snapshot throttle path only after all consumers compile.
- [ ] **Step 4: Run all unit tests, typecheck, lint, and `git diff --check`; use `rg 'SNAPSHOT_THROTTLE_MS|type: .snapshot.' src` to confirm the legacy normal path is gone.
- [ ] **Step 5: Commit** `git add src && git commit -m "refactor: consume incremental session streams"`.

### Task 9: Add long-content windowing and end-to-end performance gates

**Files:** Modify `src/components/chat/MessageList.tsx`, `src/components/chat/StreamingMessage.tsx`; Create `src/__tests__/fixtures/four-session-stream.ts`, `src/__tests__/e2e/multi-session-stream.spec.ts`.

**Interfaces:** Visible-range renderer with measured placeholders; deterministic fixture reports bytes, commits, queue peaks, checkpoint age, first paint, catch-up p95.

- [ ] **Step 1: Add failing UI/performance tests** for four sessions, 10 MiB background output, switching, hidden/restored window, permission notification, ≤64 KiB frames, ≤50 ms cached paint, ≤300 ms p95 catch-up, and zero background ChatView commits.
- [ ] **Step 2: Run the focused Playwright spec and record the expected legacy failure metrics.**
- [ ] **Step 3: Add windowing with active tail pinned and measured off-screen placeholders; expose test-only counters without changing production UI.
- [ ] **Step 4: Run `npm test`, `npm run lint`, focused Playwright, `npm run build`, and packaged Electron smoke with App Nap enabled and disabled. Confirm ≥60% renderer CPU reduction against the recorded fixture and unchanged App Nap semantics.
- [ ] **Step 5: Commit** all fixture/UI/test files with `git commit -m "perf: bound multi-session rendering work"`.

### Task 10: Final adversarial verification

**Files:** Modify only tests or documentation if verification exposes a gap.

- [ ] **Step 1: Run** `npm test && npm run lint && npm run build && npm run check:nft-trace`.
- [ ] **Step 2: Run adversarial cases:** reordered inventory, renderer/server restart between proof transitions, continuous background gaps, replay events on every send callback, saturated data socket, and control ACK timeout.
- [ ] **Step 3: Run `git diff --check`, inspect `git status --short`, and verify unrelated untracked files were not staged.**
- [ ] **Step 4: Compare implementation against every Goals, Error handling, Testing, and Success criteria item in the spec; add a named regression test for any uncovered item.**
- [ ] **Step 5: Commit only necessary verification fixes as `test: verify multi-session stream recovery`.**
