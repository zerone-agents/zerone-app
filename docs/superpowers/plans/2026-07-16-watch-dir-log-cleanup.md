# Watch Directory Log Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove routine `[watch-dir]` debug output without changing watch-directory SSE behavior.

**Architecture:** The API route keeps its watcher lifecycle, event debounce, SSE delivery, and error handling unchanged. Only normal-path `console.log` calls are removed. A source-level unit test guards against reintroducing the log marker.

**Tech Stack:** Next.js route handlers, TypeScript, Node.js built-in test runner.

## Global Constraints

- Preserve all externally observable SSE events and error handling.
- Remove only normal-path `[watch-dir]` debug logs.
- Keep the implementation within the existing route and unit-test conventions.

---

### Task 1: Remove watch-directory debug logging

**Files:**
- Modify: `src/app/api/files/watch-dir/route.ts:53-77`
- Test: `src/__tests__/unit/watch-dir-log-cleanup.test.ts`

**Interfaces:**
- Consumes: `GET()` in `src/app/api/files/watch-dir/route.ts`, which returns the existing `ReadableStream` SSE response.
- Produces: A route source with no `[watch-dir]` marker while retaining the `sendEvent`, `fs.watch`, and event-processing control flow.

- [ ] **Step 1: Write the failing test**

Create `src/__tests__/unit/watch-dir-log-cleanup.test.ts`:

```ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const routeSource = readFileSync(
  new URL('../../app/api/files/watch-dir/route.ts', import.meta.url),
  'utf8',
);

test('watch-dir route does not emit routine debug logs', () => {
  assert.doesNotMatch(routeSource, /\[watch-dir\]/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run `npm run test:unit`. Expected: the new test fails because `route.ts` contains `[watch-dir]` logging statements.

- [ ] **Step 3: Write the minimal implementation**

In `src/app/api/files/watch-dir/route.ts`, remove these four statements and leave the surrounding logic unchanged:

```ts
console.log(`[watch-dir] sendEvent triggered: ${reason}, dir=${resolvedPath}`);
console.log(`[watch-dir] SSE event sent for ${resolvedPath}`);
console.log(`[watch-dir] starting fs.watch on ${resolvedPath}, recursive=${isDarwin}`);
console.log(`[watch-dir] fs.watch event: type=${eventType}, file=${filename}, dir=${resolvedPath}`);
```

- [ ] **Step 4: Run verification**

Run `npm run test:unit`, `npm run typecheck`, and `git diff --check`. Expected: all unit tests pass, TypeScript exits with code 0, and `git diff --check` produces no output.

- [ ] **Step 5: Commit**

Run `git add src/app/api/files/watch-dir/route.ts src/__tests__/unit/watch-dir-log-cleanup.test.ts` and `git commit -m "chore: silence watch directory logs"`.
