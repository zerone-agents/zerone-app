# Interrupted stream recovery

**Goal:** On restart before commit, stop futile replay, retain received content, and immediately report interruption without inventing persistence proof.

**Architecture:** Persist an `interrupted_at` marker independently of the existing database lifecycle CHECK constraint. Inventory projects marked, uncommitted rows as `interrupted`; inventory revision advances atomically with the marker. Keep the active pointer for displaying the interrupted checkpoint until a newer generation starts. Committed generations remain unchanged. No automatic reconciliation or deletion of interrupted content.

**Tech stack:** TypeScript, SQLite, native Electron node:test, existing dual-channel stream protocol.

**Spec:** Approved multi-session live-stream design plus the user's approval to handle pre-commit crashes as explicit interruption.

**Global constraints:** Preserve applied sequence and partial content; reject stale data after interruption; do not fabricate terminal sequence, messages, or commit token. Preserve App Nap semantics and unrelated worktree changes. All new UI copy uses Chinese and English translations.

## Task 1: Durable startup transition

- [x] Add database regression in `src/__tests__/unit/stream-generation-db.test.ts`: running and terminal-uncommitted rows become interrupted; committed proof remains unchanged; restart is idempotent; fresh generation can start; interrupted generation cannot subsequently commit.
- [x] Run the test under Electron before implementation and observe failure.
- [x] Add nullable `interrupted_at INTEGER` with `addColumnIfMissing` in `migrations.ts`. Add `interruptUncommittedGenerations(at)` to `StreamGenerationStore`, using per-session outermost transactions, revision updates and existing committed inventory publication. Project `state: interrupted, interruptedAt` in inventory; retain nullable original head sequence.
- [x] Call this transition from the existing once-per-process `resetStaleRuntimeState`. Reject terminal/commit mutations on interrupted rows.
- [x] Extend descriptor validation and revision fingerprint; run native DB tests and typecheck.

## Task 2: Renderer and control recovery

- [x] Add client regression: interrupt an applied document, cancel retry timer and snapshot assembly, unsubscribe only that generation, preserve content/sequence, reject late batches, never subscribe on reconnect or foreground change.
- [x] Add an interruption projection on `StreamDocument` setting error phase and translated error code without advancing sequence; clear obsolete permission/question prompts and partial fragment decoder.
- [x] Reconstruct a stable failed control signal from the durable marker (stable event ID; fresh 250 ms delivery deadline). Repeated inventories must not repeatedly notify within the same renderer. Old interrupted generations must not overwrite a newer generation's sidebar summary.
- [x] Add Chinese/English interruption copy and update inventory summary handling.
- [x] Run client/control tests plus `scripts/repro-uncommitted-stream-restart.ts`; expect zero catch-up requests after startup recovery.

## Task 3: Verification and handoff

- [x] Run `npm test`, targeted lint and `git diff --check`; review lifecycle races and multiple generations.
- [x] Update the main implementation checkpoint with evidence and remaining full-app/native acceptance work. Commit only scoped task files, excluding `MemoryPageContent.tsx`.

Execution is inline, as already selected by the user. Tasks are independent verification milestones, not permission to claim the overall performance work complete.
