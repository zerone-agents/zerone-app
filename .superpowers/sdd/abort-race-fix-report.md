# Abort race fix report

## Scope

Fixed the two remaining P1 cancellation races in the headless cron runtime lifecycle:

1. A runtime stream that closes cleanly after its registry-owned controller is aborted now terminates as `stopped`, not `completed`.
2. A coordinator abort that arrives while `/api/chat` is still doing pre-registration work is retained and handed to the registry-owned runtime controller at registration time.

The untracked plan at `docs/superpowers/plans/2026-07-20-cron-runtime-refactor.md` was preserved and was not included in this work.

## Root causes

`StreamRegistry.consumeStream` treated every normal EOF as successful completion. The production agent client can respond to abort by closing normally, so the registry lost the controller's aborted state and exposed a false `completed` terminal snapshot. Headless cron could therefore accept the run as successful.

`postMessageAndWait` installed a one-shot abort callback that called `registry.interrupt(sessionId)`. Before `/api/chat` registered the runtime, the registry had no state for that session, so the interrupt was a no-op. The route could subsequently finish setup and start an agent after the coordinator had already cancelled the execution.

## Implementation

- Normal stream EOF now selects `stopped` whenever the registry-owned `AbortController` is aborted; non-aborted EOF retains the existing `completed` behavior.
- `StreamRegistry.interruptOrLatch` aborts an active runtime immediately or records cancellation for an imminent registration.
- `register` consumes the latch synchronously, aborts its newly-created controller with the original reason, and returns a cleanly closed source without invoking the agent factory. This prevents `streamChat` from starting after cancellation while preserving the collector/terminal lifecycle.
- `dispose` clears pending cancellation latches.
- The headless executor arms the cancellation hand-off immediately before starting the chat request. A signal already aborted before the request is rejected without creating a stale latch.

No polling or timing delay is used for the hand-off.

## Regression coverage

- `StreamRegistry.waitForCompletion` returns `stopped` for a stream that closes cleanly in response to interrupt.
- Headless execution rejects an externally stopped, clean-closing runtime rather than treating it as success.
- A coordinator abort before chat acknowledgement/registration is retained until registration; the cron execution is `interrupted`, never `succeeded`, the agent factory is never invoked, and the registered runtime terminates `stopped`.
- Existing normal completion and active-runtime abort tests continue to pass.

## Verification

- Focused unit tests: 31 passed, 0 failed.
  - `src/__tests__/unit/stream-registry.test.ts`
  - `src/__tests__/unit/cron-execution-coordinator.test.ts`
- `npm run typecheck`: passed.
- Scoped ESLint for the four changed TypeScript files: passed.
- `git diff --check`: passed.

The regressions were observed failing before the production changes: the clean close yielded `completed`, the stopped headless run resolved successfully, and pre-registration cancellation still invoked the runtime factory.
