# Headless Lifecycle Fix Report

## Outcome

Fixed the production lifecycle mismatch that allowed a Cron execution to become `succeeded` as soon as `/api/chat` returned its immediate `{ started: true }` acknowledgement. Headless execution now remains active until the registered Agent generation reaches a real terminal registry state.

## Root Cause

`src/app/api/chat/route.ts` registers the Agent stream with `StreamRegistry`, starts the independent database collector, and intentionally returns JSON immediately. `src/lib/cron/headless-executor.ts` still treated the response body as an SSE stream, so consuming the small JSON body looked like normal stream completion and returned an empty output to the coordinator.

## Changes

- Replaced the registry's 500 ms completion polling with an event-driven `waitForCompletion(sessionId, { signal })` contract that returns the authoritative terminal snapshot.
- Changed the headless executor to validate the immediate chat-start acknowledgement, then await the exact session's registry completion instead of parsing the HTTP response as SSE.
- Normal completion returns the registry's assembled final message content, with accumulated text as the fallback.
- Registry stream exceptions, Agent `error` events, and SDK error results now surface as headless failures; externally stopped generations reject rather than becoming false successes.
- Coordinator timeout/shutdown abort is wired to `StreamRegistry.interrupt(sessionId)`, which aborts the registry-owned runtime controller, while the same signal rejects the lifecycle wait.
- The default `/api/chat` response, collector ownership, renderer disconnect behavior, SSE subscribers, and runtime WebSocket protocol were not changed.

## Regression Coverage

- an immediate `/api/chat` JSON acknowledgement does not settle headless execution;
- registry completion settles execution and returns generated output;
- an Agent SSE error and an externally stopped registry generation reject execution;
- coordinator abort reaches and aborts the registry-owned runtime controller;
- the legacy executor lifecycle fixture uses the real immediate-JSON plus registry-terminal production contract.

## Verification

- Lifecycle red phase: the immediate-response and abort tests failed against the prior implementation because execution settled before registry completion and did not cancel the runtime.
- SSE failure red phase: an Agent `error` event incorrectly completed successfully before error state was preserved in the registry snapshot.
- Focused executor and registry verification: 58/58 tests passed.
- Focused success/failure/stop/abort contract verification: 17/17 coordinator tests passed.
- `npm run typecheck` passed.
- ESLint passed for all changed TypeScript source and test files.
- The full unit suite ran through all affected Cron, registry, runtime WebSocket, and downstream suites without a reported failure; its captured output was truncated before the runner summary, so this report relies on the clean focused suites for exact counts.

## Scope

The existing untracked `docs/superpowers/plans/2026-07-20-cron-runtime-refactor.md` belongs to the parent work and was preserved unchanged and excluded from this fix.
