# Cron Runtime Refactor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make persisted Cron tasks start with the local service, execute at most once per task, survive lifecycle transitions predictably, and publish UI changes over the shared runtime WebSocket.

**Architecture:** The Next service owns a `CronRuntime` that eagerly starts a scheduler and an execution coordinator. The coordinator atomically creates or skips executions in SQLite and owns abortable active jobs; the scheduler only decides when to submit a task. HTTP remains authoritative for CRUD/snapshots, while one shared WebSocket carries chat session and Cron topic events.

**Tech Stack:** Next.js 16 route handlers/instrumentation, TypeScript, better-sqlite3, Electron utility process, `ws`, node:test, existing open-agent SDK Cron types.

## Global Constraints

- Do not move Cron scheduling or headless Agent execution into Electron main.
- The runtime starts during server process initialization, never from a Renderer request.
- One task can have at most one `pending` or `running` execution; an overlap creates `skipped` and starts no Agent.
- Sleep/wake may run at most one overdue execution per task; missed intervals are not enumerated.
- No automatic retry for `failed`, `timeout`, or `interrupted` executions.
- HTTP is the source of truth after subscribe/reconnect; WebSocket only sends incremental events.
- Reuse the existing physical WebSocket and heartbeat/reconnect behavior; do not open a Cron-specific socket.

---

## File structure

| File | Responsibility |
|---|---|
| `src/lib/db/cron.ts` | Transactional execution claiming, terminal state writes, interrupted recovery, task validation-error persistence. |
| `src/lib/db/migrations.ts` | Backward-compatible SQLite schema upgrades and execution status constraints. |
| `src/lib/cron/cron-runtime.ts` | Eager runtime lifecycle: validate persisted tasks, start/stop scheduler and coordinator. |
| `src/lib/cron/execution-coordinator.ts` | Per-task non-reentrancy, abort controllers, executor lifecycle, and event publication. |
| `src/lib/cron/cron-scheduler.ts` | Calls a coordinator submission function and records fire times without owning Agent lifetime. |
| `src/lib/cron/headless-executor.ts` | Accepts an `AbortSignal` and aborts local fetch/stream consumption. |
| `src/lib/cron/cron-service.ts` | HTTP-facing facade delegating scheduling to runtime/coordinator. |
| `src/instrumentation.ts` | Starts both the WebSocket server and Cron runtime once per service process. |
| `src/lib/ws-server.ts` | Adds named topic subscriptions and Cron broadcasts to the existing connection. |
| `src/lib/chat-websocket-client.ts` | Becomes the shared runtime socket client while preserving existing chat exports. |
| `src/lib/cron-client.ts`, `src/hooks/useCronTasks.ts`, `src/hooks/useCronExecutions.ts` | Uses the shared socket for Cron deltas and HTTP refreshes for authority. |
| `src/app/api/cron/route.ts`, `src/lib/cron/cron-storage.ts`, `src/types/index.ts` | Shares validation, returns server `nextRunAt`, and exposes new task/execution fields. |

## Task 1: Persist execution lifecycle and task validation state

**Files:**
- Modify: `src/lib/db/migrations.ts:397-490`
- Modify: `src/lib/db/cron.ts`
- Modify: `src/types/index.ts:1176-1204`
- Test: `src/__tests__/unit/cron-execution-coordinator.test.ts`

**Interfaces:**
- Produces `claimCronExecution(input): { kind: 'claimed'; executionId: string } | { kind: 'skipped'; executionId: string }`.
- Produces `recoverInterruptedCronExecutions(): number`, `markCronExecutionInterrupted(id, reason)`, and `setCronTaskValidationError(id, error)`.
- Produces `CronExecutionStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'interrupted' | 'timeout'`.

- [ ] **Step 1: Write failing database tests**

```ts
it('claims one execution and records overlap as skipped atomically', () => {
  const first = claimCronExecution({ cronTaskId: 'task-1', prompt: 'run', scheduledFireTime: 1000 });
  const second = claimCronExecution({ cronTaskId: 'task-1', prompt: 'run', scheduledFireTime: 2000 });
  assert.deepEqual(first.kind, 'claimed');
  assert.deepEqual(second.kind, 'skipped');
  assert.equal(getCronExecution(second.executionId)?.status, 'skipped');
});

it('converts all pending and running executions to interrupted on startup', () => {
  createPendingAndRunningExecutions();
  assert.equal(recoverInterruptedCronExecutions(), 2);
  assert.deepEqual(getStatuses(), ['interrupted', 'interrupted']);
});
```

- [ ] **Step 2: Run the focused test to verify it fails**

Run: `npm run test:unit -- --test-name-pattern='claims one execution|converts all pending'`

Expected: FAIL because `claimCronExecution` and `recoverInterruptedCronExecutions` do not exist.

- [ ] **Step 3: Add the schema-safe storage contract**

Extend the migration setup with additive columns `cron_tasks.validation_error TEXT` and `cron_tasks.next_run_at INTEGER`. Use `ALTER TABLE ... ADD COLUMN` guarded by the existing duplicate-column pattern for installed databases. Since SQLite cannot alter a CHECK constraint, rebuild `cron_executions` into a replacement table whose status CHECK is exactly:

```sql
CHECK(status IN ('pending','running','succeeded','failed','skipped','interrupted','timeout'))
```

Copy all old statuses with this mapping: `completed -> succeeded`, `stopped -> interrupted`, `cancelled -> interrupted`, `orphaned -> interrupted`. Recreate `idx_cron_exec_task`, `idx_cron_exec_started`, and `idx_cron_exec_dedup` after the replacement.

Define the public types:

```ts
export type CronExecutionStatus =
  | 'pending' | 'running' | 'succeeded' | 'failed'
  | 'skipped' | 'interrupted' | 'timeout';

export interface CronExecution {
  // existing fields
  status: CronExecutionStatus;
  skip_reason: string | null;
}
```

Implement `claimCronExecution` as one `better-sqlite3` transaction: query the task for an active `pending/running` row; insert either a `pending` row or a `skipped` row with `skip_reason = 'task_already_running'` and `completed_at = datetime('now')`; return its id and kind. Implement recovery as one update for every active row, not a five-minute heuristic.

- [ ] **Step 4: Run focused tests to verify they pass**

Run: `npm run test:unit -- --test-name-pattern='claims one execution|converts all pending'`

Expected: PASS.

- [ ] **Step 5: Commit the database contract**

```bash
git add src/lib/db/migrations.ts src/lib/db/cron.ts src/types/index.ts src/__tests__/unit/cron-execution-coordinator.test.ts
git commit -m "feat: persist cron execution lifecycle"
```

## Task 2: Introduce an abortable execution coordinator

**Files:**
- Create: `src/lib/cron/execution-coordinator.ts`
- Modify: `src/lib/cron/headless-executor.ts`
- Test: `src/__tests__/unit/cron-execution-coordinator.test.ts`

**Interfaces:**
- Consumes Task 1 `claimCronExecution`, `updateCronExecution`, and `CronExecutionStatus`.
- Produces `CronExecutionCoordinator.submit(task, scheduledFireTime): Promise<CronExecutionResult>` and `stop({ drainMs }): Promise<void>`.
- Produces `CronHeadlessExecutor(task, executionId, signal): Promise<{ output: string }>`.

- [ ] **Step 1: Write failing coordinator tests**

```ts
it('does not start a second executor for an active task', async () => {
  const executor = deferredExecutor();
  const coordinator = new CronExecutionCoordinator({ executor, publish: () => {} });
  await coordinator.submit(task, 1000);
  const result = await coordinator.submit(task, 2000);
  assert.equal(result.status, 'skipped');
  assert.equal(executor.calls, 1);
});

it('aborts active executions and marks them interrupted after drain timeout', async () => {
  const coordinator = new CronExecutionCoordinator({ executor: neverEndingExecutor, publish: () => {} });
  await coordinator.submit(task, 1000);
  await coordinator.stop({ drainMs: 0 });
  assert.equal(lastExecution().status, 'interrupted');
});
```

- [ ] **Step 2: Run the focused tests to verify they fail**

Run: `npm run test:unit -- --test-name-pattern='does not start a second executor|aborts active executions'`

Expected: FAIL because `CronExecutionCoordinator` is absent.

- [ ] **Step 3: Implement the coordinator and abort-aware executor**

Implement the following public shape:

```ts
export type CronExecutionResult = { executionId: string; status: CronExecutionStatus };

export class CronExecutionCoordinator {
  constructor(options: {
    executor: CronHeadlessExecutor;
    publish: (event: CronExecutionEvent) => void;
  });
  submit(task: CronTask, scheduledFireTime: number): Promise<CronExecutionResult>;
  stop(options: { drainMs: number }): Promise<void>;
}
```

After a claimed row is created, register `{ executionId, controller, completion }` by `task.id`, publish `pending`, update the row to `running`, invoke the executor with `controller.signal`, then write `succeeded` with output. Map an abort to `interrupted`, an executor exception to `failed`, and always remove the active entry in `finally`. A skipped claim publishes `skipped` and never invokes the executor.

Add `signal` to all `fetch` calls in `headless-executor.ts`; while reading the response body, throw `signal.reason` if `signal.aborted`. Do not catch cancellation into a false success.

- [ ] **Step 4: Run focused tests to verify they pass**

Run: `npm run test:unit -- --test-name-pattern='does not start a second executor|aborts active executions'`

Expected: PASS.

- [ ] **Step 5: Commit the coordinator**

```bash
git add src/lib/cron/execution-coordinator.ts src/lib/cron/headless-executor.ts src/__tests__/unit/cron-execution-coordinator.test.ts
git commit -m "feat: coordinate cron executions"
```

## Task 3: Make Cron startup eager and lifecycle-owned by the service

**Files:**
- Create: `src/lib/cron/cron-runtime.ts`
- Modify: `src/lib/cron/cron-service.ts`
- Modify: `src/lib/cron/cron-scheduler.ts`
- Modify: `src/instrumentation.ts`
- Test: `src/__tests__/unit/cron-runtime.test.ts`

**Interfaces:**
- Consumes Task 2 `CronExecutionCoordinator`.
- Produces `getCronRuntime(): CronRuntime`, `CronRuntime.start()`, and `CronRuntime.stop({ drainMs })`.
- Scheduler consumes `onDue(task, scheduledFireTime)` and no longer treats Agent completion as scheduler completion.

- [ ] **Step 1: Write failing runtime and scheduler tests**

```ts
it('starts the runtime when instrumentation registers the service process', () => {
  register();
  assert.equal(getCronRuntime().isStarted(), true);
});

it('submits at most one overdue execution after a delayed check', async () => {
  await checkNow(scheduler, wakeAt);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].scheduledFireTime, expectedDueAt);
});
```

- [ ] **Step 2: Run focused tests to verify they fail**

Run: `npm run test:unit -- --test-name-pattern='starts the runtime|submits at most one overdue'`

Expected: FAIL because `CronRuntime` is absent and the scheduler still owns `onFire` semantics.

- [ ] **Step 3: Implement eager runtime ownership**

`CronRuntime.start()` must run in this order: recover active executions to `interrupted`; load tasks; validate each cron using the shared parser; disable invalid tasks and persist the parser error; instantiate scheduler/coordinator; start scheduler. Its stop sequence is scheduler stop, coordinator stop with `drainMs: 5_000`, then no further event publication.

Change scheduler options to:

```ts
type CronSchedulerOptions = {
  storage: CronStorage;
  onDue: (task: CronTask, scheduledFireTime: number) => Promise<void>;
};
```

On each due task, calculate the deterministic scheduled fire time before calling `onDue`, mark the task fired/rescheduled immediately after a successful submission (including `skipped`), and clear only scheduler-local in-flight state. The coordinator is the sole source of execution overlap protection.

In `instrumentation.register()`, call `getCronRuntime().start()` unconditionally before evaluating `ZERONE_WS_PORT`; WebSocket availability must never control Cron startup. Start `getWebSocketServer(port)` only when the configured port is valid, preserving the existing chat behavior. Retain the existing lazy `getCronService()` only as an API facade over that singleton; it must not create a second scheduler.

- [ ] **Step 4: Run focused tests to verify they pass**

Run: `npm run test:unit -- --test-name-pattern='starts the runtime|submits at most one overdue|CronScheduler'`

Expected: PASS.

- [ ] **Step 5: Commit runtime startup**

```bash
git add src/lib/cron/cron-runtime.ts src/lib/cron/cron-service.ts src/lib/cron/cron-scheduler.ts src/instrumentation.ts src/__tests__/unit/cron-runtime.test.ts
git commit -m "feat: start cron runtime with service"
```

## Task 4: Publish Cron deltas on the shared runtime WebSocket

**Files:**
- Modify: `src/lib/ws-server.ts`
- Modify: `src/lib/chat-websocket-client.ts`
- Modify: `src/types/index.ts`
- Test: `src/__tests__/unit/runtime-websocket.test.ts`

**Interfaces:**
- Produces client messages `{ type: 'subscribe'; topic: 'cron' }` and `{ type: 'unsubscribe'; topic: 'cron' }`.
- Produces server events `{ type: 'cron.task.changed'; payload: CronTask }` and `{ type: 'cron.execution.changed'; payload: CronExecution }`.
- Preserves `subscribeChatWebSocket`, `refreshChatWebSocketSubscription`, and all current chat wire messages.

- [ ] **Step 1: Write failing protocol tests**

```ts
it('broadcasts a cron execution event only to cron topic subscribers', () => {
  subscribe(clientA, { type: 'subscribe', topic: 'cron' });
  broadcastCronExecutionChanged(execution);
  assert.equal(received(clientA)[0].type, 'cron.execution.changed');
  assert.equal(received(chatOnlyClient).length, 0);
});

it('reuses one socket for chat session and cron subscriptions', async () => {
  subscribeChatWebSocket('session-1', () => {});
  subscribeCronRuntime(() => {});
  assert.equal(MockWebSocket.instances.length, 1);
});
```

- [ ] **Step 2: Run focused tests to verify they fail**

Run: `npm run test:unit -- --test-name-pattern='broadcasts a cron execution|reuses one socket'`

Expected: FAIL because topic subscriptions and `subscribeCronRuntime` do not exist.

- [ ] **Step 3: Generalize the WebSocket protocol without changing chat behavior**

Replace the client state's string-keyed session-only subscriptions with distinct keys such as `session:<id>` and `topic:cron`. Extend the parser shape to include `topic?: 'cron'`. Implement `broadcastCronTaskChanged(task)` and `broadcastCronExecutionChanged(execution)` in `ws-server.ts`; they send only to clients with `topic:cron`.

Keep the single socket instance in the client module. Add:

```ts
export function subscribeCronRuntime(
  handler: (event: CronRuntimeWebSocketEvent) => void,
): () => void;
```

Track Cron handlers independently from chat session handlers; `connect()` remains alive while either set is non-empty and re-sends both subscription kinds on open. Preserve all existing exported chat functions as wrappers or unchanged exports, so chat callers require no behavioral change.

- [ ] **Step 4: Run focused tests to verify they pass**

Run: `npm run test:unit -- --test-name-pattern='broadcasts a cron execution|reuses one socket|chat WebSocket connection state'`

Expected: PASS.

- [ ] **Step 5: Commit the shared runtime socket**

```bash
git add src/lib/ws-server.ts src/lib/chat-websocket-client.ts src/types/index.ts src/__tests__/unit/runtime-websocket.test.ts src/__tests__/unit/chat-websocket-client.test.ts
git commit -m "feat: publish cron events on runtime websocket"
```

## Task 5: Switch Cron UI to HTTP snapshots plus WebSocket deltas

**Files:**
- Modify: `src/lib/cron-client.ts`
- Modify: `src/hooks/useCronTasks.ts`
- Modify: `src/hooks/useCronExecutions.ts`
- Modify: `src/hooks/useCronScheduler.ts`
- Modify: `src/components/layout/AppShell.tsx`
- Modify: `src/components/cron/CronTaskCard.tsx`
- Test: `src/__tests__/unit/cron-client.test.ts`
- Test: `src/__tests__/unit/useCronTasks.test.ts`

**Interfaces:**
- Consumes Task 4 `subscribeCronRuntime`.
- Consumes API task shape including `nextRunAt` and `validationError`.
- Produces unchanged component-facing methods `list`, `create`, `update`, `toggle`, `onChanged`, and `onExecutionUpdated`.

- [ ] **Step 1: Write failing client/hook tests**

```ts
it('refreshes task state after a cron.task.changed event', async () => {
  cronClient.onChanged(reload);
  emitCronEvent({ type: 'cron.task.changed', payload: task });
  await flushPromises();
  assert.equal(reload.calls, 1);
});

it('uses server supplied nextRunAt instead of recalculating in the card', () => {
  renderCard({ ...task, nextRunAt: 123456 });
  assert.match(screenText(), /Next run/);
});
```

- [ ] **Step 2: Run focused tests to verify they fail**

Run: `npm run test:unit -- --test-name-pattern='refreshes task state after a cron.task.changed|uses server supplied nextRunAt'`

Expected: FAIL because Cron still uses EventSource and the card computes client-side.

- [ ] **Step 3: Replace Cron SSE subscriptions**

Remove `EventSource` ownership from `cron-client.ts`. Implement `onChanged`, `onExecutionUpdated`, and `onFire` by filtering `subscribeCronRuntime` events. On a task event, `useCronTasks` calls its existing `load()` HTTP snapshot; on an execution event, `useCronExecutions` reloads the affected task's page; `useCronScheduler` continues to drive the existing AppShell toast from the `pending` execution event. This deliberately favors correctness over hand-merging deltas.

Return `nextRunAt` and `validationError` from `SqliteCronStorage.load()` and the GET `/api/cron` route. Change `CronTaskCard` to render the supplied `nextRunAt`; when `validationError` is present, display disabled/error state and no next-run time. Delete the obsolete `/api/cron/events/route.ts` and its tests only after all consumers no longer import or fetch it.

- [ ] **Step 4: Run focused tests to verify they pass**

Run: `npm run test:unit -- --test-name-pattern='cronClient HTTP|useCronTasks|refreshes task state|uses server supplied'`

Expected: PASS.

- [ ] **Step 5: Commit UI transport migration**

```bash
git add src/lib/cron-client.ts src/hooks/useCronTasks.ts src/hooks/useCronExecutions.ts src/hooks/useCronScheduler.ts src/components/layout/AppShell.tsx src/components/cron/CronTaskCard.tsx src/app/api/cron/route.ts src/lib/cron/cron-storage.ts src/__tests__/unit/cron-client.test.ts src/__tests__/unit/useCronTasks.test.ts
git rm src/app/api/cron/events/route.ts
git commit -m "feat: sync cron ui over runtime websocket"
```

## Task 6: Wire validation, graceful Electron shutdown, and end-to-end verification

**Files:**
- Modify: `src/app/api/cron/route.ts`
- Modify: `electron/main.ts:1484-1506`
- Modify: `src/lib/cron/cron-runtime.ts`
- Test: `src/__tests__/unit/cron-runtime.test.ts`
- Test: `src/__tests__/unit/cron-executions-api.test.ts`

**Interfaces:**
- Consumes `getCronRuntime().stop({ drainMs: 5_000 })` from Task 3.
- API `POST` and `PATCH` return HTTP 400 with the shared parser error for invalid schedules.

- [ ] **Step 1: Write failing validation/shutdown tests**

```ts
it('rejects an invalid cron expression on PATCH without modifying the task', async () => {
  const response = await PATCH(request({ id: 'task-1', cron: 'bad expression' }));
  assert.equal(response.status, 400);
  assert.equal(getTask('task-1').cron, originalCron);
});

it('stops scheduling before aborting active work during runtime shutdown', async () => {
  await runtime.stop({ drainMs: 0 });
  assert.deepEqual(events, ['scheduler.stop', 'executor.abort', 'execution.interrupted']);
});
```

- [ ] **Step 2: Run focused tests to verify they fail**

Run: `npm run test:unit -- --test-name-pattern='rejects an invalid cron expression on PATCH|stops scheduling before aborting'`

Expected: FAIL because PATCH currently stores unvalidated cron and shutdown does not invoke runtime stop.

- [ ] **Step 3: Implement final lifecycle boundaries**

Extract `validateCronTaskSchedule(cron, recurring)` used by both POST and PATCH. Permit `@once` only for non-recurring tasks; otherwise require the existing 5-field parser. On update, recompute and persist `next_run_at`, clear `validation_error`, and wake the scheduler.

Before `killServer()` in Electron's `before-quit` handler, POST a local service shutdown endpoint that calls `getCronRuntime().stop({ drainMs: 5_000 })`; cap that request with a 6-second timeout, then retain `killServer()` as the safety fallback. The endpoint must bind only to the existing loopback server and return `{ ok: true }` after scheduler stop and execution interruption persistence complete.

- [ ] **Step 4: Run full verification**

Run: `npm run typecheck && npm run test:unit`

Expected: exit code 0.

Run: `npm run lint`

Expected: exit code 0.

- [ ] **Step 5: Commit integration and documentation update**

```bash
git add src/app/api/cron/route.ts electron/main.ts src/lib/cron/cron-runtime.ts src/__tests__/unit/cron-runtime.test.ts src/__tests__/unit/cron-executions-api.test.ts cron-architecture.md docs/superpowers/specs/2026-07-20-cron-runtime-design.md
git commit -m "feat: finalize cron runtime lifecycle"
```

## Plan self-review

- Spec coverage: Tasks 1–3 implement persistence, eager startup, overlap prevention, wake behavior, interruption and no-retry policy. Tasks 4–5 implement the shared WebSocket, existing AppShell fire notifications, and HTTP snapshot reconciliation. Task 6 implements shared validation and Electron shutdown.
- Placeholder scan: no implementation steps defer behavior; all lifecycle statuses and protocol names are explicit.
- Type consistency: coordinator uses Task 1's `CronExecutionStatus`; runtime owns Task 2 coordinator; WS emits the Task 1 `CronExecution` type; UI consumes Task 4 `subscribeCronRuntime`.
