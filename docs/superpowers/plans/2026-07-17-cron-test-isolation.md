# Cron Test Isolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep Cron API unit tests inside their temporary database and prevent them from invoking the real headless LLM executor.

**Architecture:** `CronService` receives its executor as an explicit dependency while defaulting to the existing production executor. API tests replace the singleton service with a service using an in-memory executor stub, so the test continues to cover execution creation and route behavior without any outbound HTTP.

**Tech Stack:** TypeScript, Next.js route handlers, node:test, better-sqlite3.

## Global Constraints

- Production Cron behavior must continue to call `executeHeadless` by default.
- Test execution must not call `fetch`, `/api/chat`, or `127.0.0.1`.
- Existing hidden sessions remain untouched.

---

### Task 1: Inject the Cron headless executor and cover the route boundary

**Files:**
- Modify: `src/lib/cron/cron-service.ts`
- Modify: `src/__tests__/unit/cron-executions-api.test.ts`

**Interfaces:**
- Produces: `CronService` constructor accepts an optional `(task: CronTask, executionId: string) => Promise<void>` executor.
- Consumes: production default `executeHeadless` and test-provided async stub.

- [x] **Step 1: Write the failing test**

Add a test setup that installs a `CronService` constructed with a stub executor, then assert a POST to `/api/cron/executions` records one stub invocation with `cron-task-1` and does not rely on an HTTP server.

- [x] **Step 2: Run test to verify it fails**

Run: `npm run test:unit -- src/__tests__/unit/cron-executions-api.test.ts`

Expected: the test fails because `CronService` cannot receive or use the injected executor.

- [x] **Step 3: Write minimal implementation**

Add an executor type and optional constructor argument to `CronService`; assign the default to `executeHeadless`. Replace both direct executor calls in `fireNow` and `handleFire` with the injected executor.

- [x] **Step 4: Run test to verify it passes**

Run: `npm run test:unit -- src/__tests__/unit/cron-executions-api.test.ts`

Expected: the test passes and no hidden session is created through the production HTTP executor.

- [x] **Step 5: Run project validation**

Run: `npm run typecheck && npm run test:unit && git diff --check`

Expected: all checks pass.
